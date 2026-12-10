from datetime import datetime, timedelta

from flask_login import UserMixin

from . import db


class User(db.Model, UserMixin):  # type: ignore # until https://github.com/python/mypy/issues/8603 is fixed
    __tablename__ = 'users'
    id = db.Column('id', db.Integer, primary_key=True)
    name = db.Column('name', db.VARCHAR(200), nullable=False, unique=True)
    card = db.Column('card', db.VARCHAR(500), unique=True)  # legacy single card, moved to Card by `flask migrate-cards`
    isop = db.Column('isop', db.Boolean, server_default=db.false(), nullable=False)
    pin = db.Column('pin', db.VARCHAR(500))
    cards = db.relationship('Card', back_populates='owner', cascade='all, delete-orphan', order_by='Card.id')


class Card(db.Model):  # type: ignore # until https://github.com/python/mypy/issues/8603 is fixed
    __tablename__ = 'cards'
    id = db.Column('id', db.Integer, primary_key=True)
    user = db.Column('user', db.Integer, db.ForeignKey('users.id', ondelete='CASCADE'), nullable=False, index=True)
    card = db.Column('card', db.VARCHAR(500), nullable=False, unique=True)  # sha256 of the card UID
    name = db.Column('name', db.VARCHAR(100), nullable=False)
    created = db.Column('created', db.TIMESTAMP(timezone=True), server_default=db.func.now())
    owner = db.relationship('User', back_populates='cards')


class Product(db.Model):  # type: ignore # until https://github.com/python/mypy/issues/8603 is fixed
    __tablename__ = 'products'
    id = db.Column('id', db.Integer, primary_key=True)
    name = db.Column('name', db.VARCHAR(50), nullable=False, unique=True)
    ean = db.Column('ean', db.BigInteger, unique=True)
    price = db.Column('price', db.Integer, nullable=False)
    visible = db.Column('visible', db.Boolean, nullable=False, server_default=db.true())
    has_alc = db.Column('has_alc', db.Boolean, nullable=False, server_default=db.false())
    is_food = db.Column('is_food', db.Boolean, nullable=False, server_default=db.false())


class Revenue(db.Model):  # type: ignore # until https://github.com/python/mypy/issues/8603 is fixed
    __tablename__ = 'revenues'
    id = db.Column('id', db.Integer, primary_key=True)
    user = db.Column('user', db.Integer, db.ForeignKey('users.id'), nullable=False)
    product = db.Column('product', db.Integer, db.ForeignKey('products.id'))
    admin_id = db.Column('admin_id', db.Integer, db.ForeignKey('users.id'))
    amount = db.Column('amount', db.Integer, nullable=False)
    date = db.Column('date', db.TIMESTAMP(timezone=True), server_default=db.func.now())
    # set for the extra booking of a gamble on the terminal, see Gamble
    gamble = db.relationship('Gamble', foreign_keys='Gamble.revenue', uselist=False, lazy='selectin', viewonly=True)

    @property
    def age(self) -> timedelta:
        date_naive = self.date.replace(tzinfo=None)
        return datetime.now() - date_naive


GAME_NAMES = {'wheel': 'Glücksrad', 'slots': 'Einarmiger Bandit', 'scratch': 'Rubbellos', 'cups': 'Hütchenspiel'}


class Gamble(db.Model):  # type: ignore # until https://github.com/python/mypy/issues/8603 is fixed
    """A purchase that was gambled on the terminal: the user pays *factor* percent of its price in the end."""

    __tablename__ = 'gambles'
    id = db.Column('id', db.Integer, primary_key=True)
    # the purchase that was gambled, at most once
    purchase = db.Column('purchase', db.Integer, db.ForeignKey('revenues.id', ondelete='CASCADE'), nullable=False, unique=True)
    # the booking of the difference, None when the price stays the same
    revenue = db.Column('revenue', db.Integer, db.ForeignKey('revenues.id', ondelete='CASCADE'), unique=True)
    game = db.Column('game', db.VARCHAR(20), nullable=False)
    factor = db.Column('factor', db.Integer, nullable=False)  # percent of the price, e.g. 0 = free, 200 = double
    created = db.Column('created', db.TIMESTAMP(timezone=True), server_default=db.func.now())

    @property
    def label(self) -> str:
        if self.factor == 0:
            outcome = 'Gratis'
        elif self.factor == 50:  # noqa: PLR2004
            outcome = 'Halber Preis'
        elif self.factor == 200:  # noqa: PLR2004
            outcome = 'Doppelter Preis'
        else:
            outcome = f'{self.factor / 100:g}-facher Preis'.replace('.', ',')
        return f'🎰 {GAME_NAMES.get(self.game, "Glücksspiel")}: {outcome}'
