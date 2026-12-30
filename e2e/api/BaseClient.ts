import { APIRequestContext, APIResponse } from '@playwright/test';

export type Query = Record<string, string | number | boolean | undefined>;

/** Thin wrapper around APIRequestContext: endpoints live in the subclasses, assertions stay in the specs. */
export class BaseClient {
  constructor(protected readonly ctx: APIRequestContext) {}

  protected clean(q?: Query): Record<string, string | number | boolean> | undefined {
    if (!q) return undefined;
    return Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined)) as Record<string, string | number | boolean>;
  }
  protected get(url: string, params?: Query): Promise<APIResponse> { return this.ctx.get(url, { params: this.clean(params) }); }
  protected post(url: string, data?: unknown): Promise<APIResponse> { return this.ctx.post(url, { data: data ?? {} }); }
  protected put(url: string, data?: unknown): Promise<APIResponse> { return this.ctx.put(url, { data: data ?? {} }); }
  protected patch(url: string, data?: unknown): Promise<APIResponse> { return this.ctx.patch(url, { data: data ?? {} }); }
  protected del(url: string, params?: Query): Promise<APIResponse> { return this.ctx.delete(url, { params: this.clean(params) }); }
  protected multipart(url: string, form: Record<string, string | { name: string; mimeType: string; buffer: Buffer }>): Promise<APIResponse> {
    return this.ctx.post(url, { multipart: form });
  }
}

/** Parses a JSON body, tolerating empty bodies. */
export async function body<T = any>(res: APIResponse): Promise<T> {
  const text = await res.text();
  return (text ? JSON.parse(text) : {}) as T;
}
