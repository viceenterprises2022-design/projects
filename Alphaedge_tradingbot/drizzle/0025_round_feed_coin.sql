-- Which Hyperliquid market a round was struck on, so it always settles on the
-- same one. NULL = written before this column, when XAU meant PAXG.
ALTER TABLE `engine_rounds` ADD COLUMN `feed_coin` text;
