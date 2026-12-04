-- phase: expand
-- Game economies (12-04; server/domain/games.js; the owner: "virtual currencies in games … where it's allowed"): the
-- prices players trade items at inside games that publish them (Old School RuneScape's Grand Exchange through the
-- RuneScape Wiki's real-time prices, Hypixel SkyBlock's bazaar through Hypixel's public API), in each game's own coin.
-- Information only: nothing here sells game items for money. Expand only.
CREATE TABLE IF NOT EXISTS trade_game_items (
    game          text COLLATE "C" NOT NULL,                     -- osrs, hypixel
    item_id       text COLLATE "C" NOT NULL,
    name          text NOT NULL,
    slug          text COLLATE "C" NOT NULL,
    extra         jsonb NOT NULL DEFAULT '{}',                   -- icon, members, buy limit, high alch, category …
    updated_at    bigint NOT NULL,
    PRIMARY KEY (game, item_id)
);
CREATE TABLE IF NOT EXISTS trade_game_latest (
    game          text COLLATE "C" NOT NULL,
    item_id       text COLLATE "C" NOT NULL,
    buy           numeric,                                       -- what buyers pay (instant buy / the high price)
    sell          numeric,                                       -- what sellers get (instant sell / the low price)
    volume_24h    numeric,                                       -- items traded in a day (OSRS) or a week / 7 (bazaar)
    value_24h     numeric,                                       -- volume × the middle price, in the game's coin
    change_24h_pct numeric,
    as_of         bigint NOT NULL,
    PRIMARY KEY (game, item_id)
);
CREATE INDEX IF NOT EXISTS trade_game_latest_value ON trade_game_latest (game, value_24h DESC NULLS LAST);
CREATE TABLE IF NOT EXISTS trade_game_points (
    game          text COLLATE "C" NOT NULL,
    item_id       text COLLATE "C" NOT NULL,
    at            bigint NOT NULL,                               -- the hour
    price         numeric NOT NULL,                              -- the middle of buy and sell
    PRIMARY KEY (game, item_id, at)
);
