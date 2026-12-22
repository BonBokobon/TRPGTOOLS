-- 入れ直した札でも作成日時・IDは変えない。従来の札は従来の作成順を使う。
ALTER TABLE board_characters ADD COLUMN entry_revision INTEGER NOT NULL DEFAULT 0;
