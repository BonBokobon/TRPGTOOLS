import type { ApiResponse, SessionIdentity } from "../../shared/models";

export interface AssetMeta {
  id: string; filename: string; contentType: string; sizeBytes: number;
  originalSizeBytes: number; optimized: boolean; createdAt: string;
}
export interface PortraitUpdate { id: string; portraitAssetId: string | null; revision: number; updatedAt: string }

export class ApiFailure extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiFailure("NETWORK", "通信に失敗しました。接続を確認してください。");
  }
}
async function parse<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null) as ApiResponse<T> | null;
  if (body?.ok) return body.data;
  throw new ApiFailure(body?.error.code ?? "HTTP_" + response.status, body?.error.message ?? `エラー（${response.status}）`);
}
const trimBase = (url: string) => url.replace(/\/$/, "");

/** 招待トークンは本文だけに載せる（URLに入れない）。 */
export async function consumeInvite(baseUrl: string, token: string, roomId?: string) {
  return parse<{ sessionToken: string; identity: SessionIdentity }>(await send(`${trimBase(baseUrl)}/api/invites/consume`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(roomId ? { token, roomId } : { token }),
  }));
}

export function createApi(baseUrl: string, sessionToken: string, onUnauthenticated: () => void = () => {}) {
  const base = trimBase(baseUrl);
  const request = (path: string, init: RequestInit = {}) =>
    send(base + path, { ...init, headers: { ...init.headers as Record<string, string>, Authorization: `Bearer ${sessionToken}` } });
  const json = async <T>(path: string, init?: RequestInit): Promise<T> => {
    try {
      return await parse<T>(await request(path, init));
    } catch (error) {
      if (error instanceof ApiFailure && error.code === "UNAUTHENTICATED") onUnauthenticated();
      throw error;
    }
  };
  const characterPath = (id: string) => `/api/characters/${encodeURIComponent(id)}`;
  return {
    session: () => json<SessionIdentity>("/api/session"),
    list: () => json<AssetMeta[]>("/api/assets"),
    upload: (file: File, signal?: AbortSignal) => {
      const form = new FormData();
      form.append("image", file);
      return json<AssetMeta>("/api/assets", { method: "POST", body: form, signal });
    },
    /** 配信には認証ヘッダーが要るので <img src> に直接指定できない。 */
    content: async (id: string) => {
      const response = await request(`/api/assets/${encodeURIComponent(id)}/content`);
      if (!response.ok) {
        if (response.status === 401) onUnauthenticated();
        await parse(response);
      }
      return response.blob();
    },
    remove: (id: string) => json<unknown>(`/api/assets/${encodeURIComponent(id)}`, { method: "DELETE" }),
    /** API_CONTRACT にはあるが、PR #13 の時点では Worker に未実装（NOT_FOUND が返る）。 */
    character: (id: string) => json<{ name?: string; data?: { portraitAssetId?: string | null } }>(characterPath(id)),
    setPortrait: (id: string, portraitAssetId: string | null) => json<PortraitUpdate>(characterPath(id), {
      method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ portraitAssetId }),
    }),
  };
}
export type Api = ReturnType<typeof createApi>;
