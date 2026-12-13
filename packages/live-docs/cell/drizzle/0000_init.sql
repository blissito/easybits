CREATE TABLE `alarms` (
	`id` text PRIMARY KEY NOT NULL,
	`doc` text NOT NULL,
	`at` integer NOT NULL,
	`every_s` integer,
	`action` text NOT NULL,
	`last_error` text
);
--> statement-breakpoint
CREATE INDEX `alarms_at` ON `alarms` (`at`);--> statement-breakpoint
CREATE INDEX `alarms_doc` ON `alarms` (`doc`);--> statement-breakpoint
CREATE TABLE `checkpoints` (
	`doc` text NOT NULL,
	`seq` integer NOT NULL,
	`state` blob NOT NULL,
	PRIMARY KEY(`doc`, `seq`)
);
--> statement-breakpoint
CREATE TABLE `docs` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`rev` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`authors` text DEFAULT '[]' NOT NULL,
	`access` text DEFAULT 'edit' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `edits` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`doc` text NOT NULL,
	`at` integer NOT NULL,
	`who` text NOT NULL,
	`name` text NOT NULL,
	`via` text NOT NULL,
	`ip` text,
	`ua` text,
	`ins` integer NOT NULL,
	`del` integer NOT NULL,
	`data` blob NOT NULL,
	`data_hash` text NOT NULL,
	`hash` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `edits_doc` ON `edits` (`doc`,`seq`);--> statement-breakpoint
CREATE TABLE `invites` (
	`doc` text NOT NULL,
	`email` text NOT NULL,
	`name` text NOT NULL,
	`invited_by` text,
	`invited_at` integer,
	`opened_at` integer,
	`wrote_at` integer,
	PRIMARY KEY(`doc`, `email`)
);
--> statement-breakpoint
CREATE TABLE `wakeups` (
	`doc` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `yclients` (
	`doc` text NOT NULL,
	`client` integer NOT NULL,
	`who` text NOT NULL,
	`name` text NOT NULL,
	`via` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`doc`, `client`)
);
--> statement-breakpoint
CREATE TABLE `yupdates` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`doc` text NOT NULL,
	`data` blob NOT NULL
);
--> statement-breakpoint
CREATE INDEX `yupdates_doc` ON `yupdates` (`doc`,`seq`);