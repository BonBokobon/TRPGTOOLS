ALTER TABLE library_characters
  ADD COLUMN template_json TEXT NOT NULL DEFAULT '{"type":"general"}';

-- 旧UIでは「戸鈴高校」タグで種類を判定していたため、移行時にタグからtemplateを復元する。
-- 学年・クラスを復元できない既存データはnullのまま保持する。
UPDATE library_characters
SET template_json = json_object(
  'type', 'tosuzu',
  'grade', CASE
    WHEN EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '1年A組') OR
         EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '1年B組') OR
         EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '1年C組') OR
         EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '1年D組') OR
         EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '1年E組') THEN 1
    WHEN EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '2年A組') OR
         EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '2年B組') OR
         EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '2年C組') OR
         EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '2年D組') OR
         EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '2年E組') THEN 2
    WHEN EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '3年A組') OR
         EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '3年B組') OR
         EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '3年C組') OR
         EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '3年D組') OR
         EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '3年E組') THEN 3
    ELSE NULL END,
  'class', CASE
    WHEN EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value IN ('1年A組','2年A組','3年A組')) THEN 'A'
    WHEN EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value IN ('1年B組','2年B組','3年B組')) THEN 'B'
    WHEN EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value IN ('1年C組','2年C組','3年C組')) THEN 'C'
    WHEN EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value IN ('1年D組','2年D組','3年D組')) THEN 'D'
    WHEN EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value IN ('1年E組','2年E組','3年E組')) THEN 'E'
    ELSE NULL END
)
WHERE EXISTS (SELECT 1 FROM json_each(library_characters.tags_json) WHERE value = '戸鈴高校');

-- 旧戸鈴キャラクターも職業は学生に統一する。
UPDATE library_characters
SET data_json = json_set(data_json, '$.occupation', '学生')
WHERE json_extract(template_json, '$.type') = 'tosuzu';
