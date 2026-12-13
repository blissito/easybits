CREATE TABLE `user_docs` (
	`doc` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`role` text DEFAULT 'owner' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `users` (
	`email` text PRIMARY KEY NOT NULL,
	`name` text,
	`picture` text,
	`created_at` integer NOT NULL,
	`last_login_at` integer NOT NULL
);
