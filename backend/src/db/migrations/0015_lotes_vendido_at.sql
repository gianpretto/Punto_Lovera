ALTER TABLE "lots" ADD COLUMN "sold_at" timestamp;--> statement-breakpoint
-- Los ya vendidos: la compra (si hubo) o la última modificación del lote
UPDATE "lots" SET "sold_at" = COALESCE((SELECT "created_at" FROM "purchases" WHERE "purchases"."lot_id" = "lots"."id"), "updated_at") WHERE "sold" = true;
