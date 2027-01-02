import type { BoardCharacterSnapshot, LibraryCharacterData, Visibility } from "./models";

// Keep the legacy CHECK constraints and make older Workers fall back to private.
export function storedVisibility(value: Visibility) {
  return value === "spoiler" ? "creator" : value;
}
export function sheetVisibility(value: "everyone" | "creator", guard: number): Visibility {
  return guard === 1 ? "spoiler" : value;
}

// Only copy fields from the three public editor tabs. The empty values keep
// older clients compatible without exposing even the IDs of private entries.
export function publicSheet(d: LibraryCharacterData): LibraryCharacterData {
  return {
    furigana:d.furigana, occupation:d.occupation, age:d.age, gender:d.gender,
    height:d.height, weight:d.weight, origin:d.origin, hairColor:d.hairColor,
    eyeColor:d.eyeColor, skinColor:d.skinColor, birthday:d.birthday,
    portraitAssetId:d.portraitAssetId, imageColor:d.imageColor,
    abilities:d.abilities, derived:d.derived, skills:d.skills,
    nativeLanguageName:d.nativeLanguageName, occupationPointsFormula:d.occupationPointsFormula,
    displaySettings: { hiddenFields:d.displaySettings.hiddenFields.filter(key =>
      ["furigana","age","gender","height","weight","origin","hairColor","eyeColor","skinColor","birthday"].includes(key)),
      hiddenFreeFieldIds:[] },
    inventory:[], weapons:[], assets:"", income:"", cash:"", realEstate:[],
    personality:"", appearance:"", familyAndFriends:"", backstory:"", memo:"", freeFields:[],
    spells:[], mythosEncounters:[], mythosItems:[], scars:[], insanityRecords:[],
  };
}

export function publicSnapshot(s: BoardCharacterSnapshot): BoardCharacterSnapshot {
  return {
    abilities:s.abilities, derived:s.derived, skills:s.skills, nativeLanguageName:s.nativeLanguageName,
    status:s.status, inventory:[], weapons:[], scars:[], insanityRecords:[],
  };
}
