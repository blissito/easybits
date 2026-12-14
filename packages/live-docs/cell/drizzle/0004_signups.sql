CREATE TABLE `signups` (
	`email` text PRIMARY KEY NOT NULL,
	`u` text NOT NULL,
	`name` text,
	`created_at` integer NOT NULL,
	`last_login_at` integer NOT NULL,
	`logins` integer DEFAULT 1 NOT NULL
);
