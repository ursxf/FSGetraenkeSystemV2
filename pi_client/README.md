# Pi Client – NFC Kiosk Terminal

This directory contains a standalone Python application that runs on a
Raspberry Pi.  It reads NFC card UIDs with a connected reader, talks to the
central **nanposweb** server via its REST API, and renders a kiosk UI in a
local browser window.

Each Pi is fully independent – multiple terminals can be used simultaneously
in different locations without interfering with each other.

---

## Architecture overview

```
┌──────────────────────── Raspberry Pi ─────────────────────────┐
│                                                                │
│  NFC reader (USB / SPI)                                        │
│       │                                                        │
│  nfc_reader.py  ──read_uid()──►  app.py  ◄──── browser        │
│                                    │        (kiosk mode)       │
│                              api_client.py                     │
│                                    │                           │
└────────────────────────────────────┼───────────────────────────┘
                                     │  HTTPS / HTTP
                              ┌──────▼──────┐
                              │  nanposweb  │
                              │  server     │
                              │  /api/nfc/* │
                              └─────────────┘
```

`app.py` runs two things concurrently:

1. A **background thread** that continuously polls the NFC reader.  When a
   card is detected it calls `/api/nfc/identify`, updates the in-memory state
   machine, and optionally fetches extra data (product list or user list).

2. A **local Flask web server** (default port `8080`) that serves the kiosk
   UI.  The browser polls `/api/state` every 500 ms and navigates to the
   correct screen whenever the state changes.

---

## Screens

| State | Screen | Description |
|-------|--------|-------------|
| `idle` | **Idle** | "Karte antippen" – waits for a card scan |
| `user` | **Product grid** | Shows all visible drinks with prices for the identified user |
| `admin` | **Admin panel** | Lists all users with balances; admin can top up or charge |
| `success` | **Success** | Confirmation message; auto-returns to idle after 3 s |
| `error` | **Error** | Error message; auto-returns to idle after 5 s |

---

## Requirements

- Raspberry Pi (any model with USB or SPI/I2C support)
- Supported NFC reader, e.g.:
  - **ACR122U** (USB) – plug-and-play on Raspberry Pi OS
  - **PN532** breakout board via SPI or UART
- Python 3.11+
- A running **nanposweb** server with `NFC_API_KEY` configured

---

## Installation

```bash
# 1. Install system packages (ACR122U / libnfc)
sudo apt update && sudo apt install -y libnfc-dev libusb-dev

# 2. Create a virtual environment
python3 -m venv .venv
source .venv/bin/activate

# 3. Install Python dependencies
pip install -r requirements.txt

# 4. For real NFC hardware also install nfcpy
pip install nfcpy

# 5. Copy and edit the configuration
cp config.py.example config.py
nano config.py        # set SERVER_URL and API_KEY at minimum
```

### Server-side configuration

In the nanposweb server's `instance/config.py`, add:

```python
# Generate with: python -c "import secrets; print(secrets.token_urlsafe(32))"
NFC_API_KEY = 'your-long-random-secret-here'
```

The same value must be set as `API_KEY` in the Pi's `config.py`.

---

## Registering NFC cards

Cards are registered in the nanposweb web interface:

1. Log in as the user (or as an admin).
2. Go to **Account → Change Card**.
3. Enter the card's UID (the hex string printed by `nfc-list` or visible in
   the Pi client logs).
4. Save.

The UID is stored as a SHA-256 hash – the plaintext UID is never kept on the
server.

---

## Running

```bash
source .venv/bin/activate
python app.py
```

Open a browser to `http://localhost:8080` (or the configured `PORT`).

For kiosk mode on Raspberry Pi OS with a touchscreen, add this to
`~/.config/lxsession/LXDE-pi/autostart`:

```
@chromium-browser --kiosk --noerrdialogs --disable-infobars --autoplay-policy=no-user-gesture-required http://localhost:8080
```

---

## Shame sound

When a purchase leaves the buyer's balance at or below `SHAME_THRESHOLD`
(euros, e.g. `-10`), the success screen asks the buyer to top up and the
kiosk browser plays a random sound from the folder `SHAME_SOUND_DIR`
(default `sounds/shame/`, not shipped with the repository).  While that folder
is missing or empty, the single file `SHAME_SOUND_FILE` is played instead.

```python
SHAME_THRESHOLD = -10
SHAME_SOUND_DIR = 'sounds/shame'
SHAME_SOUND_FILE = 'sounds/shame.mp3'
```

Chromium must be started with `--autoplay-policy=no-user-gesture-required`,
otherwise it may block the sound.  If the sound cannot be played, the screen
behaves like a normal success screen.

The purchase itself is booked as usual – the sound is only played afterwards.

While the shame sound plays, the "Zurück" button is hidden so it cannot be cut short.

## Sound volume

`SOUND_VOLUME` sets the volume of all sounds in percent (default `50`).

## Brainrot mode

Admins can switch it on and off in the admin panel.  It replaces the idle screen
with a vertical video feed and gameplay videos on both sides; scanning a card
works as usual.  It is off after a restart.  Content (not shipped, no restart needed):

- `videos/reels/` – vertical videos for the feed (mp4, webm)
- `videos/gameplay/` – muted videos for the left and right side
- `videos/links.txt` – one TikTok (`https://www.tiktok.com/@name/video/123`) or
  Instagram (`https://www.instagram.com/reel/abc/`) link per line, `#` for comments

With `BRAINROT_TIKTOK = True` (default) the kiosk opens the real TikTok feed instead,
with the gameplay on both sides.  This needs the extension in `kiosk_extension/`; start
Chromium with `--load-extension=/path/to/pi_client/kiosk_extension` (set up by
`setup_pi_lite.sh`).  It expects the client on port 8080.  Without the extension, or while
TikTok does not load, the feed from the files and links above is shown.

Personal TikTok/Instagram feeds cannot be embedded in that feed.  TikToks play on their own,
Instagram reels have to be started by tapping and do not advance automatically.
Use H.264 with at most 720p – up to three videos play at once.

## Top-up sounds

After a top-up in the admin panel the success screen plays `TOPUP_BIG_SOUND_FILE`
when more than `TOPUP_BIG_THRESHOLD` euros were added, otherwise `TOPUP_SOUND_FILE`.
Charging a balance plays no sound.  The files are not shipped with the repository.

```python
TOPUP_BIG_THRESHOLD = 30
TOPUP_SOUND_FILE = 'sounds/kaching.mp3'
TOPUP_BIG_SOUND_FILE = 'sounds/money.mp3'
```

### Audio setup on the Pi

The kiosk browser plays the sound through ALSA.  On a Pi that has never
played audio:

```bash
sudo apt-get install -y alsa-utils
sudo usermod -a -G audio $USER      # log out / reboot afterwards
aplay -l                            # list output devices (HDMI, headphones, USB, …)
speaker-test -c 2 -t wav -l 1       # test the default device
```

If the sound comes out of the wrong device, set the default card (number from
`aplay -l`) in `~/.asoundrc`, e.g. for card 1:

```
defaults.pcm.card 1
defaults.ctl.card 1
```

Adjust the volume with `alsamixer` (F6 selects the card).

---

## Mock mode (testing without hardware)

Set `NFC_MOCK = True` in `config.py`.  The reader will simulate a card scan
every `NFC_MOCK_DELAY` seconds using the UID in `NFC_MOCK_UID`.  Make sure
that UID is registered in the server database.

---

## Running multiple Pis

Each Pi runs its own independent instance of `app.py` pointing at the same
central nanposweb server.  No additional configuration is needed – they simply
make independent HTTP calls to the shared server.

---

## Troubleshooting

| Problem | Solution |
|---------|----------|
| `nfcpy` can't find the reader | Check USB connection; run `nfc-list` to verify the reader is detected by libnfc |
| "NFC API not configured on this server" (503) | Set `NFC_API_KEY` in the server's `instance/config.py` and restart |
| "Unauthorized" (401) | Check that `API_KEY` in `config.py` matches `NFC_API_KEY` on the server |
| "Card not registered" (404) | Register the card UID via **Account → Change Card** in the web UI |
| Screen stays on idle after card scan | Check server logs and Pi logs for error messages |
