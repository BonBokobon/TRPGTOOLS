import { ApiFailure, type Api } from "./api";
import { serverMessage } from "./logic";
import type { Lock } from "./lock";

export interface PortraitState {
  characterId: string | null;
  characterName: string | null;
  /** false のときは現在の立ち絵を取得できていない。 */
  known: boolean;
  assetId: string | null;
  revision: number | null;
  phase: "idle" | "loading" | "saving";
  message: string;
  failed: boolean;
}

/** 対象キャラと現在の立ち絵。表示を変えるのはサーバーが成功を返したときだけ。 */
export function createPortrait(api: Pick<Api, "character" | "setPortrait">, lock: Lock, onChange: (state: PortraitState) => void) {
  let state: PortraitState = {
    characterId: null, characterName: null, known: false, assetId: null, revision: null, phase: "idle", message: "", failed: false,
  };
  let generation = 0;
  const update = (patch: Partial<PortraitState>) => { state = { ...state, ...patch }; onChange(state); };
  const failureOf = (error: unknown) => error instanceof ApiFailure ? error : new ApiFailure("UNKNOWN", "失敗しました。");

  return {
    get state() { return state; },
    canSave: () => !!state.characterId && state.phase === "idle" && !lock.busy,

    async load(characterId: string) {
      if (state.phase === "saving") return;
      const current = ++generation;
      const id = characterId.trim();
      update({ characterId: null, characterName: null, known: false, assetId: null, revision: null, phase: id ? "loading" : "idle", message: "", failed: false });
      if (!id) return;
      try {
        const character = await api.character(id);
        if (current !== generation) return;
        update({ characterId: id, characterName: character.name, known: true, assetId: character.data.portraitAssetId ?? null, revision: character.revision, phase: "idle" });
      } catch (error) {
        if (current !== generation) return;
        const failure = failureOf(error);
        update({ phase: "idle", message: serverMessage(failure.code, failure.message), failed: true });
      }
    },

    async save(assetId: string | null): Promise<boolean> {
      const characterId = state.characterId;
      if (!characterId || state.phase !== "idle") return false;
      let saved = false;
      await lock.run(async () => {
        update({ phase: "saving", message: "保存しています…", failed: false });
        try {
          const revision = state.revision;
          if (revision === null) throw new ApiFailure("CHARACTER_REVISION_CONFLICT", "キャラクターを読み直してください。");
          const result = await api.setPortrait(characterId, assetId, revision);
          saved = true;
          update({ known: true, assetId: result.data.portraitAssetId ?? null, revision: result.revision, phase: "idle", message: result.data.portraitAssetId ? "立ち絵を設定しました。" : "立ち絵を外しました。" });
        } catch (error) {
          const failure = failureOf(error);
          const reason = failure.code === "NETWORK"
            ? "通信に失敗し、保存できたか確認できません。もう一度保存してください。"
            : serverMessage(failure.code, failure.message);
          update({ phase: "idle", message: `保存できませんでした。表示は変更していません。${reason}`, failed: true });
        }
      });
      return saved;
    },
  };
}
export type Portrait = ReturnType<typeof createPortrait>;
