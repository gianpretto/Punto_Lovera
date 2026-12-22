-- Las ofertas arrancan en cero: el precio base es solo un dato interno.
-- Lotes sin vender y sin ofertas que todavía tenían la base como precio actual.
UPDATE "lots" SET "current_price" = 0
WHERE "sold" = false
  AND "leader_id" IS NULL
  AND "leader_floor_bidder_id" IS NULL
  AND "current_price" = "starting_price"
  AND NOT EXISTS (SELECT 1 FROM "bids" WHERE "bids"."lot_id" = "lots"."id" AND "bids"."voided_at" IS NULL);
