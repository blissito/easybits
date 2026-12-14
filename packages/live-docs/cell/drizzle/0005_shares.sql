CREATE TABLE `shares` (
	`email` text NOT NULL,
	`doc` text NOT NULL,
	`via` text NOT NULL,
	`role` text DEFAULT 'edit' NOT NULL,
	`by` text,
	`at` integer NOT NULL,
	PRIMARY KEY(`email`, `doc`)
);
--> statement-breakpoint
CREATE INDEX `shares_email` ON `shares` (`email`,`at`);