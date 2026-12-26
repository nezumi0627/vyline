CREATE TABLE IF NOT EXISTS `app_accounts` (
	`account_id` text PRIMARY KEY NOT NULL,
	`dir_name` text NOT NULL,
	`registered_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `app_migrations` (
	`name` text PRIMARY KEY NOT NULL,
	`applied_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `blocked_contacts` (
	`account_id` text NOT NULL,
	`mid` text NOT NULL,
	`updated_at` text DEFAULT (datetime('now')) NOT NULL,
	PRIMARY KEY(`account_id`, `mid`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_blocked_contacts_account` ON `blocked_contacts` (`account_id`,`mid`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_account_state_v2` (
	`account_id` text PRIMARY KEY NOT NULL,
	`last_op_revision` text,
	`chats_synced_at` text
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_box_order_v2` (
	`account_id` text NOT NULL,
	`position` integer NOT NULL,
	`chat_mid` text NOT NULL,
	PRIMARY KEY(`account_id`, `position`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_local_read_v2` (
	`account_id` text NOT NULL,
	`chat_mid` text NOT NULL,
	`message_id` text NOT NULL,
	`at` text NOT NULL,
	PRIMARY KEY(`account_id`, `chat_mid`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_message_history_v2` (
	`account_id` text NOT NULL,
	`chat_mid` text NOT NULL,
	`message_id` text NOT NULL,
	`position` integer NOT NULL,
	`state` text NOT NULL,
	`text` text,
	`content_type` text NOT NULL,
	`updated_time` integer NOT NULL,
	PRIMARY KEY(`account_id`, `chat_mid`, `message_id`, `position`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_message_metadata_v2` (
	`account_id` text NOT NULL,
	`chat_mid` text NOT NULL,
	`message_id` text NOT NULL,
	`owner` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	PRIMARY KEY(`account_id`, `chat_mid`, `message_id`, `owner`, `key`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_message_reactions_v2` (
	`account_id` text NOT NULL,
	`chat_mid` text NOT NULL,
	`message_id` text NOT NULL,
	`owner` text NOT NULL,
	`position` integer NOT NULL,
	`from_mid` text NOT NULL,
	`at_millis` integer NOT NULL,
	`reaction_type` integer NOT NULL,
	PRIMARY KEY(`account_id`, `chat_mid`, `message_id`, `owner`, `position`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_message_readers_v2` (
	`account_id` text NOT NULL,
	`chat_mid` text NOT NULL,
	`message_id` text NOT NULL,
	`owner` text NOT NULL,
	`position` integer NOT NULL,
	`reader_mid` text NOT NULL,
	PRIMARY KEY(`account_id`, `chat_mid`, `message_id`, `owner`, `position`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_message_snapshots_v2` (
	`account_id` text NOT NULL,
	`chat_mid` text NOT NULL,
	`message_id` text NOT NULL,
	`from_mid` text NOT NULL,
	`to_mid` text NOT NULL,
	`text` text,
	`content_type` text NOT NULL,
	`created_time` integer NOT NULL,
	`is_my_message` integer NOT NULL,
	`metadata_state` integer DEFAULT 0 NOT NULL,
	`read_count` integer,
	`read_by_present` integer DEFAULT 0 NOT NULL,
	`seen` integer,
	`related_message_id` text,
	`related_message_present` integer DEFAULT 0 NOT NULL,
	`sticker_animated` integer,
	`sticker_sticky` integer,
	`reactions_present` integer DEFAULT 0 NOT NULL,
	`saved_at` text,
	`message_state` text,
	PRIMARY KEY(`account_id`, `chat_mid`, `message_id`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_message_tombstones_v2` (
	`account_id` text NOT NULL,
	`chat_mid` text NOT NULL,
	`message_id` text NOT NULL,
	PRIMARY KEY(`account_id`, `chat_mid`, `message_id`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_messages_v2` (
	`account_id` text NOT NULL,
	`chat_mid` text NOT NULL,
	`message_id` text NOT NULL,
	`from_mid` text NOT NULL,
	`to_mid` text NOT NULL,
	`text` text,
	`content_type` text NOT NULL,
	`created_time` integer NOT NULL,
	`is_my_message` integer NOT NULL,
	`metadata_state` integer DEFAULT 0 NOT NULL,
	`read_count` integer,
	`read_by_present` integer DEFAULT 0 NOT NULL,
	`seen` integer,
	`related_message_id` text,
	`related_message_present` integer DEFAULT 0 NOT NULL,
	`sticker_animated` integer,
	`sticker_sticky` integer,
	`reactions_present` integer DEFAULT 0 NOT NULL,
	`saved_at` text,
	`message_state` text,
	`history_present` integer DEFAULT 0 NOT NULL,
	`is_deleted` integer DEFAULT 0 NOT NULL,
	`deleted_at` text,
	PRIMARY KEY(`account_id`, `chat_mid`, `message_id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `chat_messages_v2_order_idx` ON `chat_messages_v2` (`account_id`,`chat_mid`,"created_time" desc,CASE WHEN "message_id" GLOB '*[^0-9]*' OR "message_id" = '' THEN 1 ELSE 0 END DESC,CASE WHEN "message_id" GLOB '*[^0-9]*' OR "message_id" = '' THEN 0 ELSE length("message_id") END DESC,"message_id" desc);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `chat_messages_v2_id_idx` ON `chat_messages_v2` (`account_id`,`message_id`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_messages_synced_v2` (
	`account_id` text NOT NULL,
	`chat_mid` text NOT NULL,
	`synced_at` text NOT NULL,
	PRIMARY KEY(`account_id`, `chat_mid`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_operation_inbox_v1` (
	`account_id` text NOT NULL,
	`batch_id` text NOT NULL,
	`payload_json` text NOT NULL,
	`revision` text NOT NULL,
	`global_revision` text NOT NULL,
	`individual_revision` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`account_id`, `batch_id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `chat_operation_inbox_v1_order_idx` ON `chat_operation_inbox_v1` (`account_id`,`created_at`,`batch_id`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_operation_sync_cursor_v1` (
	`account_id` text PRIMARY KEY NOT NULL,
	`revision` text NOT NULL,
	`global_revision` text NOT NULL,
	`individual_revision` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `chat_records_v2` (
	`account_id` text NOT NULL,
	`mid` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`has_messages` integer NOT NULL,
	`last_message_time` integer,
	`last_message_id` text,
	`last_message_preview` text,
	`thumbnail_url` text,
	`unread_count` integer,
	`is_official` integer,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`account_id`, `mid`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `protocol_kv` (
	`account_id` text NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	PRIMARY KEY(`account_id`, `key`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `read_chat_v4` (
	`account_id` text NOT NULL,
	`chat_mid` text NOT NULL,
	`state_version` integer DEFAULT 0 NOT NULL,
	`source` text NOT NULL,
	`observed_at` text NOT NULL,
	`attempted_at` text NOT NULL,
	`fail_streak` integer DEFAULT 0 NOT NULL,
	`stale` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`account_id`, `chat_mid`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `read_interval_v4` (
	`account_id` text NOT NULL,
	`chat_mid` text NOT NULL,
	`reader_mid` text NOT NULL,
	`start_message_id` text NOT NULL,
	`end_message_id` text NOT NULL,
	`start_order_key` text NOT NULL,
	`end_order_key` text NOT NULL,
	`start_time` text,
	`end_time` text,
	`observed_at` text NOT NULL,
	PRIMARY KEY(`account_id`, `chat_mid`, `reader_mid`, `start_message_id`, `end_message_id`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `read_interval_v4_message_idx` ON `read_interval_v4` (`account_id`,`chat_mid`,`start_order_key`,`end_order_key`,`reader_mid`);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `read_interval_v4_reader_idx` ON `read_interval_v4` (`account_id`,`chat_mid`,`reader_mid`,`start_order_key`,`end_order_key`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `read_reader_v4` (
	`account_id` text NOT NULL,
	`chat_mid` text NOT NULL,
	`reader_mid` text NOT NULL,
	`latest_end_message_id` text NOT NULL,
	`latest_end_order_key` text NOT NULL,
	`latest_end_time` text,
	`interval_count` integer NOT NULL,
	PRIMARY KEY(`account_id`, `chat_mid`, `reader_mid`)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `talk_event_outbox_v1` (
	`account_id` text NOT NULL,
	`seq` integer NOT NULL,
	`payload_json` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`account_id`, `seq`)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `talk_event_outbox_v1_created_idx` ON `talk_event_outbox_v1` (`account_id`,`seq`);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS `talk_event_outbox_state_v1` (
	`account_id` text PRIMARY KEY NOT NULL,
	`last_seq` integer NOT NULL
);
