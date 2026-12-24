import type { EndpointConfig } from "../config.mjs";
import type { EndpointKind, EndpointSnapshot, PollTier } from "../model.mjs";
import type { LocalStateFile } from "../state.mjs";
import type { HttpRequester } from "./http.mjs";

export interface ProbeContext {
  pollTier: PollTier;
  nowMs: number;
  state: LocalStateFile;
  secrets: readonly string[];
  systemdState: string;
  systemdUnitInstalled: boolean;
  request: HttpRequester;
}

export interface ActionContext {
  nowMs: number;
  secrets: readonly string[];
  request: HttpRequester;
}

export interface ProviderActionResult {
  ok: boolean;
  message: string;
}

export interface InferenceProvider {
  readonly kind: EndpointKind;
  probe(endpoint: EndpointConfig, ctx: ProbeContext): Promise<EndpointSnapshot>;
  loadModel(
    endpoint: EndpointConfig,
    modelId: string,
    ctx: ActionContext,
  ): Promise<ProviderActionResult>;
  unloadModel(
    endpoint: EndpointConfig,
    modelId: string,
    ctx: ActionContext,
  ): Promise<ProviderActionResult>;
}
