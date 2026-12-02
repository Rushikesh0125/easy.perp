-- Extra targets (partial take-profits) chosen by the user, as a JSON array of prices.
ALTER TABLE orders ADD COLUMN targets_json TEXT;
ALTER TABLE positions ADD COLUMN targets_json TEXT;
