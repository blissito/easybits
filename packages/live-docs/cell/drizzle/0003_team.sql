CREATE TABLE `team_members` (
	`email` text PRIMARY KEY NOT NULL,
	`u` text NOT NULL,
	`added_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `users` ADD `seats` integer;--> statement-breakpoint
ALTER TABLE `users` ADD `team_of` text;--> statement-breakpoint
ALTER TABLE `users` ADD `team_of_name` text;