CREATE TABLE "floor_bidders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"auction_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bids" ADD COLUMN "floor_bidder_id" uuid;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN "floor_bidder_name" text;--> statement-breakpoint
ALTER TABLE "lots" ADD COLUMN "leader_floor_bidder_id" uuid;--> statement-breakpoint
ALTER TABLE "floor_bidders" ADD CONSTRAINT "floor_bidders_auction_id_auctions_id_fk" FOREIGN KEY ("auction_id") REFERENCES "public"."auctions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bids" ADD CONSTRAINT "bids_floor_bidder_id_floor_bidders_id_fk" FOREIGN KEY ("floor_bidder_id") REFERENCES "public"."floor_bidders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_leader_floor_bidder_id_floor_bidders_id_fk" FOREIGN KEY ("leader_floor_bidder_id") REFERENCES "public"."floor_bidders"("id") ON DELETE no action ON UPDATE no action;