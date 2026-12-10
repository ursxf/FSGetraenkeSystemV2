"""Raspberry Pi NFC POS display client.

Runs a local Flask web server that renders the kiosk UI.  A background daemon
thread continuously polls the NFC reader; when a card is detected it calls the
nanposweb server API to identify the user and transitions the shared state
machine so that the browser (running in kiosk mode) automatically shows the
correct screen.

State machine
-------------

::

    idle ──(card detected)──► identify ──(any user)──► user ──(buy)──► success ──► idle
                                                       │  └──(buy, GAMBLE_CHANCE)──► gamble_offer ──(no)──► success
                                                       │                                └──(yes)──► gamble ──► idle
                                         │             │                              ▲
                                         │             └──(admin clicks admin menu)──► admin ──(back)──► user
                                         │                                            └──(done/timeout)──► success ──► idle
                                         └──(error at any point)──► error ──(after 4 s)──► idle

Screens
-------

* **idle**    – "Karte antippen" splash; polls ``/api/state`` every 500 ms.
* **user**    – product grid for the identified user; admin users also see an
                "Admin-Menu" button that leads to the admin screen.
* **admin**   – list of users with balance-recharge controls; reached via the
                "Admin-Menu" button on the user screen.
* **success** – purchase confirmation; auto-redirects to idle after 3 s.
* **gamble_offer** – "Willst du zocken?" after some purchases.
* **gamble**  – one of four casino games showing the already booked outcome.
* **error**   – error message; auto-redirects to idle after 4 s.

Each Raspberry Pi runs its own instance and is completely independent.
"""

from __future__ import annotations

import importlib.util
import logging
import os
import random
import re
import threading
import time
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from fractions import Fraction
from typing import Any, Optional, Union

import requests
from flask import Flask, abort, jsonify, redirect, render_template, request, send_file, send_from_directory, url_for
from werkzeug.wrappers import Response

from api_client import APIError, NFCApiClient
from nfc_reader import NFCReader, build_reader

logging.basicConfig(level=logging.INFO, format='%(asctime)s %(levelname)s %(name)s: %(message)s')
logger = logging.getLogger(__name__)

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

_DEFAULT_CONFIG: dict[str, Any] = {
    'SERVER_URL': 'http://localhost:5000',
    'API_KEY': '',
    'IDLE_TIMEOUT': 60,       # seconds before returning to idle after inactivity
    'NFC_POLL_INTERVAL': 0.3,  # seconds between NFC polls while idle
    'NFC_MOCK': False,
    'NFC_MOCK_UID': '04AABBCCDD',
    'NFC_MOCK_DELAY': 3.0,
    'NFC_PATH': 'usb',
    # Pre-defined top-up amounts shown as quick buttons in the admin panel (euros)
    'TOPUP_AMOUNTS': [10, 20, 30, 50],
    'CALENDARS': [],
    'CALENDAR_EVENT_LIMIT': 8,
    'CALENDAR_POLL_INTERVAL': 900,  # 15 minutes
    'MOST_WANTED_LIMIT': 5,
    'MOST_WANTED_POLL_INTERVAL': 60,  # 60 seconds
    'PIR_PIN': 17,
    'DISPLAY_TIMEOUT': 120,
    # Play the shame sound when a purchase leaves the balance at or below this
    # value (euros, e.g. -10).  None disables the feature.
    'SHAME_THRESHOLD': None,
    # Show a "please pay" banner on the product screen when the balance is at
    # or below this value (euros).  None disables the banner.
    'DEBT_WARNING_THRESHOLD': -30,
    # Folder with shame sounds, a random one is played each time.  Falls back
    # to SHAME_SOUND_FILE while the folder is missing or empty.
    'SHAME_SOUND_DIR': 'sounds/shame',
    'SHAME_SOUND_FILE': 'sounds/shame.mp3',
    # Volume of all sounds in percent (0 = silent, 100 = full volume).
    'SOUND_VOLUME': 50,
    # Sounds played after a top-up in the admin panel: the big one when more
    # than TOPUP_BIG_THRESHOLD euros are added, the normal one otherwise.
    'TOPUP_BIG_THRESHOLD': 30,
    'TOPUP_SOUND_FILE': 'sounds/kaching.mp3',
    'TOPUP_BIG_SOUND_FILE': 'sounds/money.mp3',
    # Folder with the content of the brainrot mode: reels/, links.txt
    'BRAINROT_DIR': 'videos',
    # Volume of the brainrot videos in percent
    'BRAINROT_VOLUME': 50,
    # Show the real TikTok feed (needs the browser extension in kiosk_extension/)
    'BRAINROT_TIKTOK': True,
    # Chance in percent that buying a single drink is followed by the offer to
    # gamble (0 = never).
    'GAMBLE_CHANCE': 0,
    # Games picked at random: wheel, slots, scratch, cups
    'GAMBLE_GAMES': ['wheel', 'slots', 'scratch', 'cups'],
    # Possible outcomes: factor = share of the price paid in the end (0 = free,
    # 2 = double), weight = relative chance.  The average factor must be at
    # least 1, so the drinks fund never loses money – otherwise gambling is off.
    'GAMBLE_OUTCOMES': [
        {'label': 'Gratis', 'factor': 0, 'weight': 30},
        {'label': 'Halber Preis', 'factor': 0.5, 'weight': 10},
        {'label': 'Glück gehabt', 'factor': 1, 'weight': 15},
        {'label': 'Doppelter Preis', 'factor': 2, 'weight': 45},
    ],
    # No offer when the balance after the purchase is at or below this value
    # (euros).  None offers it to everyone.
    'GAMBLE_MIN_BALANCE': -30,
    # Seconds until an unanswered offer counts as "no"
    'GAMBLE_OFFER_TIMEOUT': 15,
    # Only play for show: the whole game, but in the end the normal price is
    # paid and a screen explains that gambling is not allowed in Germany.
    # Nothing is booked, so this also works with an older server.
    'GAMBLE_FAKE': True,
}

GAMBLE_GAMES = ('wheel', 'slots', 'scratch', 'cups')
GAMBLE_MAX_FACTOR = 500  # percent, the server refuses more
_rng = random.SystemRandom()

# Sound name (see /sound/<name>) -> config keys of the file or folder to play,
# the first one that yields a file wins.  For a folder a random file is used.
SOUND_FILES = {
    'shame': ('SHAME_SOUND_DIR', 'SHAME_SOUND_FILE'),
    'topup': ('TOPUP_SOUND_FILE',),
    'topup_big': ('TOPUP_BIG_SOUND_FILE',),
}
SOUND_EXTENSIONS = ('.mp3', '.ogg', '.wav', '.m4a', '.aac', '.flac', '.opus', '.webm')

VIDEO_EXTENSIONS = ('.mp4', '.webm', '.m4v')
# Links in links.txt -> embeddable player (the feeds themselves cannot be embedded)
_TIKTOK_LINK = re.compile(r'https?://(?:www\.|m\.)?tiktok\.com/(?:@[\w.-]+/video|player/v1)/(\d+)')
_INSTAGRAM_LINK = re.compile(r'https?://(?:www\.)?instagram\.com/(?:[\w.]+/)?(?:reels?|p)/([\w-]+)')

# ---------------------------------------------------------------------------
# Shared application state (protected by _state_lock)
# ---------------------------------------------------------------------------

_state_lock = threading.Lock()
_state: dict[str, Any] = {
    'mode': 'idle',       # idle | user | admin | success | error
    'card_uid': None,     # card UID of the currently active user
    'user_id': None,
    'user_name': None,
    'balance': None,      # in cents
    'is_admin': False,
    'favorites': [],      # [product_id, …]
    'products': [],       # [{id, name, price}, …]  (fetched once, cached)
    'users': [],          # [{id, name, balance}, …]  (admin only)
    'upcoming_events': [],# [{title, start, end, color, name, ...}, …]
    'most_wanted': [],    # [{id, name, balance, debt}, …]
    'rich_bitches': [],   # [{id, name, balance}, …]
    'message': '',
    'sound': None,        # sound played on the success screen (key of SOUND_FILES)
    'last_activity': time.monotonic(),
    'brainrot': False,    # show the brainrot mode instead of the idle screen
    'brainrot_muted': False,
    'gamble': None,       # offer and outcome of a gamble on the last purchase
    '_version': 0,        # incremented on every state change for polling
}


def _set_state(**kwargs: Any) -> None:
    """Update *_state* under the lock and bump the version counter."""
    with _state_lock:
        _state.update(kwargs)
        _state['last_activity'] = time.monotonic()
        _state['_version'] += 1


def _reset_to_idle() -> None:
    with _state_lock:
        _state.update({
            'mode': 'idle',
            'card_uid': None,
            'user_id': None,
            'user_name': None,
            'balance': None,
            'is_admin': False,
            'favorites': [],
            'products': [],
            'users': [],
            'message': '',
            'sound': None,
            'gamble': None,
            'last_activity': time.monotonic(),
        })
        # Keep upcoming_events and most_wanted unmodified on reset!
        _state['_version'] += 1


# ---------------------------------------------------------------------------
# Background threads
# ---------------------------------------------------------------------------

def _calendar_worker(config: dict[str, Any]) -> None:
    """Background thread: periodically fetch and parse .ics calendars."""
    import ics

    calendars = config.get('CALENDARS', [])
    if not calendars:
        return

    poll_interval = int(config.get('CALENDAR_POLL_INTERVAL', 900))
    limit = int(config.get('CALENDAR_EVENT_LIMIT', 8))
    german_weekdays = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']

    while True:
        events: list[dict[str, Any]] = []
        now = datetime.now(timezone.utc)
        today = datetime.now().date()
        tomorrow = today + timedelta(days=1)

        for cal_config in calendars:
            url = cal_config.get('url')
            color = cal_config.get('color', '#0d6efd')
            name = cal_config.get('name', 'Kalender')

            if not url:
                continue

            try:
                if url.startswith(('http://', 'https://')):
                    r = requests.get(url, timeout=10)
                    r.raise_for_status()
                    cal = ics.Calendar(r.text)
                else:
                    with open(url, 'r', encoding='utf-8') as f:
                        cal = ics.Calendar(f.read())

                for ev in cal.timeline:
                    if not getattr(ev, 'begin', None):
                        continue

                    begin_dt = ev.begin.datetime if hasattr(ev.begin, 'datetime') else ev.begin
                    end_val = getattr(ev, 'end', None)
                    end_dt = end_val.datetime if (end_val and hasattr(end_val, 'datetime')) else (end_val or begin_dt)

                    # Timezone-safe comparison to filter past events
                    cmp_dt = end_dt
                    if cmp_dt.tzinfo is None:
                        cmp_dt = cmp_dt.replace(tzinfo=timezone.utc)
                    if cmp_dt < now:
                        continue

                    # Convert to local time for display
                    local_start = begin_dt.astimezone() if begin_dt.tzinfo else begin_dt
                    local_end = end_dt.astimezone() if end_dt.tzinfo else end_dt
                    event_date = local_start.date()

                    # German date formatting
                    weekday_str = german_weekdays[local_start.weekday()]
                    if event_date == today:
                        date_str = 'Heute'
                    elif event_date == tomorrow:
                        date_str = 'Morgen'
                    elif event_date.year == today.year:
                        date_str = f"{weekday_str}, {local_start.strftime('%d.%m.')}"
                    else:
                        date_str = f"{weekday_str}, {local_start.strftime('%d.%m.%Y')}"

                    all_day = getattr(ev, 'all_day', False)
                    if all_day:
                        time_str = 'Ganztägig'
                    elif local_end and local_end.date() == event_date and (local_end != local_start):
                        time_str = f"{local_start.strftime('%H:%M')} – {local_end.strftime('%H:%M')} Uhr"
                    else:
                        time_str = f"{local_start.strftime('%H:%M')} Uhr"

                    events.append({
                        'title': ev.name or 'Termin',
                        'start': local_start,
                        'end': local_end,
                        'color': color,
                        'name': name,
                        'calendar_name': name,
                        'all_day': all_day,
                        'location': getattr(ev, 'location', '') or '',
                        'date_str': date_str,
                        'time_str': time_str,
                    })
            except Exception as e:
                logger.warning('Failed to load calendar %s: %s', url, e)

        # Sort by start time and take configured limit
        events.sort(key=lambda x: x['start'])
        upcoming = events[:limit]

        with _state_lock:
            old_events = _state.get('upcoming_events', [])
            _state['upcoming_events'] = upcoming

            # If the events changed and we are on the idle screen, bump the version
            # so the frontend reloads and picks up the new calendar events.
            if old_events != upcoming and _state['mode'] == 'idle':
                _state['_version'] += 1

        time.sleep(poll_interval)


def _debtors_worker(client: NFCApiClient, config: dict[str, Any]) -> None:
    """Background thread: periodically fetch top debtors / most wanted list."""
    poll_interval = float(config.get('MOST_WANTED_POLL_INTERVAL', 60))
    limit = int(config.get('MOST_WANTED_LIMIT', 10))

    while True:
        try:
            debtors = client.get_debtors(limit=limit)
            rich = client.get_rich_bitches(limit=limit)
            with _state_lock:
                old_debtors = _state.get('most_wanted', [])
                old_rich = _state.get('rich_bitches', [])
                _state['most_wanted'] = debtors
                _state['rich_bitches'] = rich
                if (old_debtors != debtors or old_rich != rich) and _state['mode'] == 'idle':
                    _state['_version'] += 1
        except Exception as exc:
            logger.warning('Failed to refresh debtors/rich_bitches: %s', exc)

        time.sleep(poll_interval)


def _refresh_debtors_async() -> None:
    """Trigger an immediate asynchronous update of the Most Wanted debtor list."""
    def _run() -> None:
        if _api_client is None:
            return
        try:
            limit = int(_config.get('MOST_WANTED_LIMIT', 5))
            debtors = _api_client.get_debtors(limit=limit)
            rich = _api_client.get_rich_bitches(limit=limit)
            with _state_lock:
                _state['most_wanted'] = debtors
                _state['rich_bitches'] = rich
                if _state['mode'] == 'idle':
                    _state['_version'] += 1
        except Exception as exc:
            logger.warning('Async debtors/rich_bitches refresh failed: %s', exc)

    threading.Thread(target=_run, daemon=True, name='debtors-refresh').start()


def _nfc_worker(reader: NFCReader, client: NFCApiClient, config: dict[str, Any], display_manager: Any = None) -> None:
    """Background thread: poll NFC reader and handle card events."""
    poll_interval = float(config.get('NFC_POLL_INTERVAL', 0.3))
    idle_timeout = float(config.get('IDLE_TIMEOUT', 60))

    while True:
        # --- idle-timeout watchdog ---
        with _state_lock:
            mode = _state['mode']
            last_activity = _state['last_activity']

        if mode != 'idle' and (time.monotonic() - last_activity) > idle_timeout:
            logger.info('Idle timeout – resetting to idle')
            _reset_to_idle()
            time.sleep(poll_interval)
            continue

        # --- only scan when on idle screen ---
        if mode != 'idle':
            time.sleep(poll_interval)
            continue

        # --- try to read a card ---
        try:
            uid = reader.read_uid()
        except Exception:  # noqa: BLE001
            logger.exception('NFC read error')
            time.sleep(poll_interval)
            continue

        if not uid:
            time.sleep(poll_interval)
            continue

        logger.info('Card detected: %s', uid)
        if display_manager:
            display_manager.wake()
        _handle_card_scan(uid, client)


def _handle_card_scan(uid: str, client: NFCApiClient) -> None:
    """Identify the card and update the shared state accordingly."""
    try:
        user_info = client.identify(uid)
    except APIError as exc:
        if exc.status_code == 404:
            _set_state(mode='error', message=f'Karte nicht registriert.\nKarten-ID: {uid}')
        else:
            _set_state(mode='error', message=f'Serverfehler: {exc}')
        logger.warning('identify failed for uid=%s: %s', uid, exc)
        return

    is_admin: bool = user_info.get('is_admin', False)

    # Always show the product grid first – admins get an extra button to open
    # the admin panel from there.
    with _state_lock:
        cached_products = list(_state['products'])

    if not cached_products:
        try:
            cached_products = client.get_products()
        except APIError as exc:
            _set_state(mode='error', message=f'Produkte konnten nicht geladen werden: {exc}')
            logger.warning('get_products failed: %s', exc)
            return

    _set_state(
        mode='user',
        card_uid=uid,
        user_id=user_info['user_id'],
        user_name=user_info['name'],
        balance=user_info['balance'],
        is_admin=is_admin,
        favorites=user_info.get('favorites', []),
        products=cached_products,
        users=[],
    )
    logger.info(
        '%s screen for %s (balance: %d ct)',
        'Admin+Product' if is_admin else 'Product',
        user_info['name'],
        user_info['balance'],
    )


# ---------------------------------------------------------------------------
# Flask application
# ---------------------------------------------------------------------------

app = Flask(__name__)


def _read_config() -> dict[str, Any]:
    """Load config from ``config.py`` next to this file (if it exists)."""
    cfg = dict(_DEFAULT_CONFIG)
    spec = importlib.util.spec_from_file_location('pi_client_config', 'config.py')
    if spec and spec.loader:
        module = importlib.util.module_from_spec(spec)
        try:
            spec.loader.exec_module(module)  # type: ignore[union-attr]
            for key in _DEFAULT_CONFIG:
                if hasattr(module, key):
                    cfg[key] = getattr(module, key)
        except Exception:  # noqa: BLE001
            logger.exception('Failed to load config.py – using defaults')
    return cfg


_config: dict[str, Any] = {}
_api_client: Optional[NFCApiClient] = None
_display_manager: Any = None


_bg_threads_started = False
_bg_threads_lock = threading.Lock()


def _ensure_background_workers(client: NFCApiClient, cfg: dict[str, Any]) -> None:
    global _bg_threads_started
    with _bg_threads_lock:
        if _bg_threads_started:
            return
        _bg_threads_started = True

        if cfg.get('CALENDARS'):
            cal_thread = threading.Thread(
                target=_calendar_worker,
                args=(cfg,),
                daemon=True,
                name='cal-worker',
            )
            cal_thread.start()
            logger.info('Calendar worker thread started')

        debtors_thread = threading.Thread(
            target=_debtors_worker,
            args=(client, cfg),
            daemon=True,
            name='debtors-worker',
        )
        debtors_thread.start()
        logger.info('Debtors worker thread started')


@app.before_request
def _lazy_init() -> None:
    """Initialise config and client on first request (avoids circular init)."""
    global _config, _api_client  # noqa: PLW0603
    if _api_client is None:
        _config = _read_config()
        _api_client = NFCApiClient(_config['SERVER_URL'], _config['API_KEY'])
        _ensure_background_workers(_api_client, _config)


# ---------------------------------------------------------------------------
# Helper
# ---------------------------------------------------------------------------


def _fmt_currency(cents: Optional[int]) -> str:
    if cents is None:
        return '–'
    return f'{cents / 100:.2f} €'.replace('.', ',')


app.jinja_env.filters['fmt_currency'] = _fmt_currency  # type: ignore[assignment]


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.route('/')
def index() -> Union[str, Response]:
    with _state_lock:
        mode = _state['mode']
        upcoming_events = _state.get('upcoming_events', [])
        most_wanted = _state.get('most_wanted', [])
        rich_bitches = _state.get('rich_bitches', [])

    if mode == 'idle' and _state['brainrot']:
        items = _brainrot_items()
        random.shuffle(items)
        return render_template('brainrot.html', items=items, volume=_brainrot_volume(), muted=_state['brainrot_muted'])
    if mode == 'idle':
        calendars = _config.get('CALENDARS', _DEFAULT_CONFIG['CALENDARS'])
        return render_template(
            'idle.html',
            upcoming_events=upcoming_events,
            most_wanted=most_wanted,
            rich_bitches=rich_bitches,
            calendars=calendars,
        )
    if mode == 'user':
        with _state_lock:
            ctx = dict(_state)
        threshold = _config.get('DEBT_WARNING_THRESHOLD', _DEFAULT_CONFIG['DEBT_WARNING_THRESHOLD'])
        debt_warning = round(float(threshold) * 100) if threshold is not None else None
        return render_template('user.html', debt_warning=debt_warning, **ctx)
    if mode == 'admin':
        with _state_lock:
            ctx = dict(_state)
        topup_amounts = _config.get('TOPUP_AMOUNTS', _DEFAULT_CONFIG['TOPUP_AMOUNTS'])
        return render_template('admin.html', topup_amounts=topup_amounts, **ctx)
    if mode in ('gamble_offer', 'gamble'):
        with _state_lock:
            gamble = dict(_state['gamble'] or {})
            user_name = _state['user_name']
        if not gamble:
            _reset_to_idle()
            return redirect(url_for('index'))
        if mode == 'gamble_offer':
            timeout = int(_config.get('GAMBLE_OFFER_TIMEOUT', _DEFAULT_CONFIG['GAMBLE_OFFER_TIMEOUT']))
            return render_template('gamble_offer.html', gamble=gamble, user_name=user_name,
                                   outcomes=_gamble_view(_gamble_outcomes() or []), timeout=timeout,
                                   volume=_sound_volume(), fake=_gamble_fake())
        return render_template('gamble.html', gamble=gamble, user_name=user_name, volume=_sound_volume())
    if mode in ('success', 'error'):
        with _state_lock:
            msg = _state['message']
            sound = _state['sound'] if mode == 'success' else None
        return render_template('result.html', mode=mode, message=msg, sound=sound, volume=_sound_volume())

    return redirect(url_for('index'))


@app.route('/api/state')
def api_state() -> Response:
    """Polling endpoint: returns current mode and version counter as JSON."""
    with _state_lock:
        return jsonify({
            'mode': _state['mode'],
            'version': _state['_version'],
            'brainrot': _state['brainrot'],
            'brainrot_tiktok': bool(_config.get('BRAINROT_TIKTOK', _DEFAULT_CONFIG['BRAINROT_TIKTOK'])),
            'brainrot_volume': _brainrot_volume(),
            'brainrot_muted': _state['brainrot_muted'],
            'display_on': _display_manager is None or _display_manager.is_on,
        })


# ---------------------------------------------------------------------------
# Brainrot mode
# ---------------------------------------------------------------------------


def _brainrot_dir() -> str:
    path = _config.get('BRAINROT_DIR') or _DEFAULT_CONFIG['BRAINROT_DIR']
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), path)


def _brainrot_volume() -> float:
    """Return the volume of the videos between 0 and 1."""
    volume = float(_config.get('BRAINROT_VOLUME', _DEFAULT_CONFIG['BRAINROT_VOLUME']))
    return max(0.0, min(volume, 100.0)) / 100


def _brainrot_reels() -> list[str]:
    """Return the names of the local video files."""
    try:
        return sorted(f for f in os.listdir(os.path.join(_brainrot_dir(), 'reels')) if f.lower().endswith(VIDEO_EXTENSIONS))
    except OSError:
        return []


def _brainrot_items() -> list[dict[str, str]]:
    """Return the feed: local reels and the TikTok/Instagram links from links.txt."""
    items = [
        {'type': 'video', 'src': url_for('brainrot_video', name=n)} for n in _brainrot_reels()
    ]
    try:
        with open(os.path.join(_brainrot_dir(), 'links.txt'), encoding='utf-8-sig', errors='replace') as file:
            lines = [line.strip() for line in file]
    except OSError:
        lines = []
    for line in lines:
        if not line or line.startswith('#'):
            continue
        if match := _TIKTOK_LINK.match(line):
            src = f'https://www.tiktok.com/player/v1/{match[1]}?autoplay=1&rel=0&description=1&music_info=1'
            items.append({'type': 'tiktok', 'src': src})
        elif match := _INSTAGRAM_LINK.match(line):
            items.append({'type': 'instagram', 'src': f'https://www.instagram.com/reel/{match[1]}/embed/'})
        else:
            logger.warning('Unsupported link in links.txt: %s', line)
    return items


@app.route('/brainrot/reels/<name>')
def brainrot_video(name: str) -> Response:
    """Serve a local video (supports range requests)."""
    if not name.lower().endswith(VIDEO_EXTENSIONS):
        abort(404)
    return send_from_directory(os.path.join(_brainrot_dir(), 'reels'), name)


@app.route('/api/brainrot/mute', methods=['POST'])
def brainrot_mute() -> Response:
    """Mute or unmute the brainrot videos (the other sounds are not affected)."""
    with _state_lock:
        _state['brainrot_muted'] = request.form.get('muted') == 'true'
    return jsonify({'ok': True})


@app.route('/api/brainrot/touch', methods=['POST'])
def brainrot_touch() -> Response:
    """Keep the display awake while somebody uses the brainrot mode."""
    if _display_manager is not None and _state['brainrot']:
        _display_manager.wake()
    return jsonify({'ok': True})


@app.route('/admin/brainrot', methods=['POST'])
def admin_brainrot() -> Response:
    """Switch the brainrot mode on or off (admins only)."""
    with _state_lock:
        allowed = _state['mode'] == 'admin' and _state['is_admin'] and _state['card_uid']
    if allowed:
        _set_state(brainrot=request.form.get('enabled') == 'true')
        _reset_to_idle()
    return redirect(url_for('index'))


@app.route('/purchase', methods=['POST'])
def purchase() -> Response:
    """Handle product selection from the user screen."""
    product_id = request.form.get('product_id', type=int)
    if product_id is None:
        _set_state(mode='error', message='Kein Produkt ausgewählt.')
        return redirect(url_for('index'))

    with _state_lock:
        uid = _state.get('card_uid')
        user_name = _state.get('user_name', '')

    if not uid:
        _reset_to_idle()
        return redirect(url_for('index'))

    if _api_client is None:
        _reset_to_idle()
        return redirect(url_for('index'))

    try:
        result = _api_client.purchase(uid, product_id)
    except APIError as exc:
        _set_state(mode='error', message=f'Kauf fehlgeschlagen: {exc}')
        return redirect(url_for('index'))

    msg = (
        f'{user_name} hat {result["product_name"]} für '
        f'{_fmt_currency(result["amount"])} gekauft.\n'
        f'Neues Guthaben: {_fmt_currency(result["new_balance"])}'
    )
    sound = 'shame' if _is_shameful(result['new_balance']) else None
    if _offer_gamble(result):
        gamble = {
            'revenue_id': result['revenue_id'],
            'product': result['product_name'],
            'price': result['amount'],
            'balance': result['new_balance'],
        }
        _set_state(mode='gamble_offer', message=msg, sound=sound, gamble=gamble)
    else:
        _set_state(mode='success', message=msg, sound=sound)
    _refresh_debtors_async()
    return redirect(url_for('index'))


# ---------------------------------------------------------------------------
# Gambling after a purchase
# ---------------------------------------------------------------------------


def _gamble_fake() -> bool:
    return bool(_config.get('GAMBLE_FAKE', _DEFAULT_CONFIG['GAMBLE_FAKE']))


def _gamble_outcomes() -> Optional[list[dict[str, Any]]]:
    """Return the configured outcomes with the factor in percent.

    Returns None – gambling is off – when the config is invalid or the average
    factor is below 1, i.e. when the drinks fund could lose money.  Exact
    fractions avoid rounding errors in that check.  In the fake mode no money
    moves, so only the format is checked there.
    """
    raw = _config.get('GAMBLE_OUTCOMES', _DEFAULT_CONFIG['GAMBLE_OUTCOMES'])
    outcomes = []
    try:
        for item in raw:
            factor = Decimal(str(item['factor'])) * 100
            weight = Fraction(str(item['weight']))
            if factor != factor.to_integral_value() or not 0 <= factor <= GAMBLE_MAX_FACTOR or weight <= 0:
                raise ValueError(item)
            outcomes.append({'label': str(item.get('label') or ''), 'factor': int(factor), 'weight': weight,
                             'symbol': str(item.get('symbol') or '')})
    except (KeyError, TypeError, ValueError, ArithmeticError):
        logger.exception('GAMBLE_OUTCOMES is invalid – gambling is off')
        return None
    if not outcomes:
        return None
    total = sum(o['weight'] for o in outcomes)
    expected = sum(o['factor'] * o['weight'] for o in outcomes) / total
    if expected < 100 and not _gamble_fake():  # noqa: PLR2004
        logger.error('GAMBLE_OUTCOMES: the average factor is %.3f, below 1 – gambling is off', expected / 100)
        return None
    return outcomes


def _gamble_view(outcomes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Outcomes for the templates: plain numbers and the chance in percent."""
    total = sum(o['weight'] for o in outcomes)
    return [
        {'label': o['label'], 'factor': o['factor'], 'chance': float(o['weight'] / total * 100), 'symbol': o['symbol']}
        for o in outcomes
    ]


def _gamble_games() -> list[str]:
    games = _config.get('GAMBLE_GAMES', _DEFAULT_CONFIG['GAMBLE_GAMES']) or []
    return [g for g in games if g in GAMBLE_GAMES]


def _offer_gamble(result: dict[str, Any]) -> bool:
    """Decide whether the purchase in *result* is followed by the gamble offer."""
    chance = float(_config.get('GAMBLE_CHANCE', _DEFAULT_CONFIG['GAMBLE_CHANCE']) or 0)
    if chance <= 0 or result['amount'] <= 0:
        return False
    if 'revenue_id' not in result and not _gamble_fake():
        return False  # a server without gambling
    min_balance = _config.get('GAMBLE_MIN_BALANCE', _DEFAULT_CONFIG['GAMBLE_MIN_BALANCE'])
    if min_balance is not None and result['new_balance'] <= round(float(min_balance) * 100):
        return False
    if _gamble_outcomes() is None or not _gamble_games():
        return False
    return _rng.random() * 100 < chance


@app.route('/gamble/decline', methods=['POST'])
def gamble_decline() -> Response:
    """No gamble: show the normal purchase confirmation."""
    with _state_lock:
        offered = _state['mode'] == 'gamble_offer' and not (_state['gamble'] or {}).get('playing')
    if offered:
        _set_state(mode='success')  # message and sound of the purchase are still set
    return redirect(url_for('index'))


@app.route('/gamble/play', methods=['POST'])
def gamble_play() -> Response:
    """Decide the outcome and book it, the game only shows it afterwards.

    Booking first means the outcome cannot be escaped by waiting, reloading or
    walking away during the animation.  In the fake mode nothing is booked:
    the purchase stays at the normal price.
    """
    with _state_lock:
        gamble = _state['gamble']
        if _state['mode'] != 'gamble_offer' or not gamble or gamble.get('playing'):
            return redirect(url_for('index'))
        gamble['playing'] = True  # only once, even when tapped twice
        gamble = dict(gamble)
        uid = _state['card_uid']
        message = _state['message']

    outcomes = _gamble_outcomes()
    games = _gamble_games()
    fake = _gamble_fake()
    if not outcomes or not games or not uid or (_api_client is None and not fake):
        _set_state(mode='success')
        return redirect(url_for('index'))

    game = _rng.choice(games)
    index = _rng.choices(range(len(outcomes)), weights=[float(o['weight']) for o in outcomes])[0]
    factor = outcomes[index]['factor']
    if fake:
        booked = {'amount': 0, 'new_balance': gamble['balance']}
    else:
        try:
            booked = _api_client.gamble(uid, gamble['revenue_id'], factor, game)  # type: ignore[union-attr]
        except APIError as exc:
            logger.warning('gamble failed: %s', exc)
            _set_state(mode='success', message=f'{message}\n\nZocken ging leider nicht ({exc}), es bleibt beim normalen Preis.')
            return redirect(url_for('index'))

    gamble.update(
        game=game,
        outcomes=_gamble_view(outcomes),
        outcome=index,
        fake=fake,
        would_pay=round(gamble['price'] * factor / 100),  # what the outcome means without the fake mode
        paid=gamble['price'] - booked['amount'],
        new_balance=booked['new_balance'],
    )
    logger.info('gamble%s: %s on %s, factor %d%%', ' (fake)' if fake else '', game, gamble['product'], factor)
    _set_state(mode='gamble', gamble=gamble)
    _refresh_debtors_async()
    return redirect(url_for('index'))


MAX_MULTI_ITEMS = 50  # upper bound for one multi purchase (sum of all quantities)


@app.route('/purchase/multi', methods=['POST'])
def purchase_multi() -> Response:
    """Handle a multi purchase from the checkout overview.

    The form contains one ``item`` field per product as ``"<product_id>:<quantity>"``.
    The server API only books one product per call, so each unit is booked
    individually.  If a call fails, the units booked so far stay booked and
    are listed on the error screen.
    """
    items: list[tuple[int, int]] = []
    try:
        for raw in request.form.getlist('item'):
            product_id, quantity = (int(part) for part in raw.split(':'))
            if quantity > 0:
                items.append((product_id, quantity))
    except ValueError:
        items = []

    total_units = sum(quantity for _, quantity in items)
    if not items or total_units > MAX_MULTI_ITEMS:
        _set_state(mode='error', message='Ungültige Auswahl.')
        return redirect(url_for('index'))

    with _state_lock:
        uid = _state.get('card_uid')
        user_name = _state.get('user_name', '')

    if not uid or _api_client is None:
        _reset_to_idle()
        return redirect(url_for('index'))

    booked: dict[str, list[int]] = {}  # product name -> [quantity, amount in cents]
    booked_units = 0
    new_balance: Optional[int] = None
    try:
        for product_id, quantity in items:
            for _ in range(quantity):
                result = _api_client.purchase(uid, product_id)
                line = booked.setdefault(result['product_name'], [0, 0])
                line[0] += 1
                line[1] += result['amount']
                booked_units += 1
                new_balance = result['new_balance']
    except APIError as exc:
        logger.warning('multi purchase aborted after %d of %d units: %s', booked_units, total_units, exc)
        msg = f'Kauf nach {booked_units} von {total_units} Getränken abgebrochen: {exc}'
        if booked:
            msg += '\nBereits gebucht:\n' + _format_booked(booked)
            msg += f'\nNeues Guthaben: {_fmt_currency(new_balance)}'
        _set_state(mode='error', message=msg)
        if booked:
            _refresh_debtors_async()
        return redirect(url_for('index'))

    total = sum(amount for _, amount in booked.values())
    msg = (
        f'{user_name} hat gekauft:\n{_format_booked(booked)}\n'
        f'Gesamt: {_fmt_currency(total)}\n'
        f'Neues Guthaben: {_fmt_currency(new_balance)}'
    )
    _set_state(mode='success', message=msg, sound='shame' if _is_shameful(new_balance) else None)
    _refresh_debtors_async()
    return redirect(url_for('index'))


def _format_booked(booked: dict[str, list[int]]) -> str:
    return '\n'.join(
        f'{quantity}× {name} ({_fmt_currency(amount)})' for name, (quantity, amount) in booked.items()
    )


@app.route('/api/touch', methods=['POST'])
def api_touch() -> Response:
    """Keep the session alive while the user is selecting (resets the idle timeout)."""
    with _state_lock:
        if _state['mode'] in ('user', 'admin', 'gamble_offer', 'gamble'):
            _state['last_activity'] = time.monotonic()
    return jsonify({'ok': True})


def _is_shameful(new_balance: int) -> bool:
    """Return True if *new_balance* (cents) is at or below ``SHAME_THRESHOLD``."""
    threshold = _config.get('SHAME_THRESHOLD')
    if threshold is None:
        return False
    return new_balance <= round(float(threshold) * 100)


def _sound_volume() -> float:
    """SOUND_VOLUME as a factor between 0 and 1."""
    volume = float(_config.get('SOUND_VOLUME', _DEFAULT_CONFIG['SOUND_VOLUME']))
    return max(0.0, min(volume, 100.0)) / 100


def _topup_sound(amount: float) -> str:
    """Return the sound for a top-up of *amount* euros."""
    threshold = _config.get('TOPUP_BIG_THRESHOLD', _DEFAULT_CONFIG['TOPUP_BIG_THRESHOLD'])
    if threshold is not None and amount > float(threshold):
        return 'topup_big'
    return 'topup'


def _sound_path(name: str) -> Optional[str]:
    """Return the file to play for *name*, picking a random one from a folder."""
    for key in SOUND_FILES[name]:
        path = _config.get(key, _DEFAULT_CONFIG.get(key))
        if not path:
            continue
        if not os.path.isabs(path):
            path = os.path.join(os.path.dirname(os.path.abspath(__file__)), path)
        if os.path.isdir(path):
            files = [
                os.path.join(path, f) for f in os.listdir(path)
                if f.lower().endswith(SOUND_EXTENSIONS) and os.path.isfile(os.path.join(path, f))
            ]
            if files:
                return random.choice(files)  # noqa: S311
        elif os.path.isfile(path):
            return path
    return None


@app.route('/sound/<name>')
def sound(name: str) -> Response:
    """Serve the configured sound file for *name* (see ``SOUND_FILES``)."""
    if name not in SOUND_FILES:
        abort(404)
    path = _sound_path(name)
    if path is None:
        logger.warning('No sound file found for %s', name)
        abort(404)
    response = send_file(path)
    response.headers['Cache-Control'] = 'no-store'  # a folder yields a different file each time
    return response


@app.route('/admin/balance', methods=['POST'])
def admin_balance() -> Response:
    """Handle balance adjustment from the admin panel."""
    user_id = request.form.get('user_id', type=int)
    amount = request.form.get('amount', type=float)
    recharge = request.form.get('recharge', 'true').lower() == 'true'

    if user_id is None or amount is None or amount <= 0:
        _set_state(mode='error', message='Ungültige Eingabe.')
        return redirect(url_for('index'))

    with _state_lock:
        admin_uid = _state.get('card_uid')
        admin_name = _state.get('user_name', 'Admin')
        users = _state.get('users', [])

    user_name = next((u['name'] for u in users if u['id'] == user_id), f'Nutzer #{user_id}')

    if not admin_uid:
        _reset_to_idle()
        return redirect(url_for('index'))

    if _api_client is None:
        _reset_to_idle()
        return redirect(url_for('index'))

    try:
        result = _api_client.admin_balance(admin_uid, user_id, amount, recharge)
    except APIError as exc:
        _set_state(mode='error', message=f'Buchung fehlgeschlagen: {exc}')
        return redirect(url_for('index'))

    action = 'aufgeladen' if recharge else 'abgebucht'
    msg = (
        f'{user_name} wurden {_fmt_currency(int(amount * 100))} durch {admin_name} {action}.\n'
        f'Neues Guthaben: {_fmt_currency(result["new_balance"])}'
    )
    _set_state(mode='success', message=msg, sound=_topup_sound(amount) if recharge else None)
    _refresh_debtors_async()
    return redirect(url_for('index'))


@app.route('/reset')
def reset() -> Response:
    """Manually reset to idle (e.g. user presses Cancel)."""
    _reset_to_idle()
    return redirect(url_for('index'))


@app.route('/admin')
def admin_panel() -> Union[str, Response]:
    """Open the admin panel for the currently identified admin user."""
    with _state_lock:
        is_admin = _state.get('is_admin', False)
        admin_uid = _state.get('card_uid')

    if not is_admin or not admin_uid:
        return redirect(url_for('index'))

    if _api_client is None:
        return redirect(url_for('index'))

    try:
        users = _api_client.get_users(admin_uid)
    except APIError as exc:
        _set_state(mode='error', message=f'Nutzerliste konnte nicht geladen werden: {exc}')
        logger.warning('get_users failed: %s', exc)
        return redirect(url_for('index'))

    _set_state(mode='admin', users=users)
    return redirect(url_for('index'))


@app.route('/admin/back')
def admin_back() -> Response:
    """Return from the admin panel to the product grid."""
    with _state_lock:
        is_admin = _state.get('is_admin', False)

    if is_admin:
        _set_state(mode='user')
    else:
        _reset_to_idle()
    return redirect(url_for('index'))


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def main() -> None:
    global _display_manager  # noqa: PLW0603
    cfg = _read_config()
    reader = build_reader(cfg)
    client = NFCApiClient(cfg['SERVER_URL'], cfg['API_KEY'])

    # Warm up product cache
    try:
        products = client.get_products()
        with _state_lock:
            _state['products'] = products
        logger.info('Loaded %d products from server', len(products))
    except APIError as exc:
        logger.warning('Could not pre-fetch products: %s', exc)

    # Warm up Most Wanted / Debtors cache
    try:
        limit = int(cfg.get('MOST_WANTED_LIMIT', 5))
        debtors = client.get_debtors(limit=limit)
        rich = client.get_rich_bitches(limit=limit)
        with _state_lock:
            _state['most_wanted'] = debtors
            _state['rich_bitches'] = rich
        logger.info('Loaded %d debtors and %d rich bitches from server', len(debtors), len(rich))
    except APIError as exc:
        logger.warning('Could not pre-fetch debtors/rich bitches: %s', exc)

    # Initialize DisplayManager
    from display import DisplayManager
    display_manager = DisplayManager(cfg.get('PIR_PIN'), int(cfg.get('DISPLAY_TIMEOUT', 120)))
    display_manager.start()
    _display_manager = display_manager

    # Start NFC polling thread
    nfc_thread = threading.Thread(
        target=_nfc_worker,
        args=(reader, client, cfg, display_manager),
        daemon=True,
        name='nfc-worker',
    )
    nfc_thread.start()
    logger.info('NFC worker thread started')

    # Start background workers (calendar and debtors)
    _ensure_background_workers(client, cfg)

    # Start Flask (blocks until Ctrl-C)
    app.run(
        host='127.0.0.1',
        port=int(cfg.get('PORT', 8080)),
        debug=False,
        use_reloader=False,
    )

    reader.close()


if __name__ == '__main__':
    main()

