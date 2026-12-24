import { inject, onScopeDispose, reactive } from "vue";
import { useNodeId } from "@vue-flow/core";

export type NodeDocumentState = { dirty: boolean; error: string; deleted: boolean };

export type NodePersistenceContext = {
  directory: string;
  canvasPath: string;
  save(signal?: AbortSignal): Promise<void>;
};

export function useNodePersistence() {
  return inject<(() => NodePersistenceContext | undefined) | undefined>("nodePersistence", undefined);
}

export type NodeProjectContext = {
  close(error?: unknown): void;
  chooseAssetFolder?(defaultName: string): Promise<string | undefined>;
  saveAssets?(folder: string, files: { path: string; file: Blob }[], signal?: AbortSignal): Promise<string>;
};

export function useNodeProject() {
  return inject<NodeProjectContext | undefined>("nodeProject", undefined);
}

export type NodeCollabContext = {
  peer(): string;
  send(nodeId: string, payload: unknown): void;
  on(nodeId: string, listener: (payload: unknown) => void): () => void;
  onReconnect(listener: () => void): () => void;
};

export function useNodeCollab() {
  return inject<NodeCollabContext | undefined>("nodeCollab", undefined);
}

export type NodeDocumentContext = {
  targets: Map<string, HTMLElement>;
  mounts: Map<string, (target: HTMLElement) => () => void>;
  states: Map<string, { dirty: boolean; error: string }>;
};

export function useNodeDocumentState() {
  const context = inject<NodeDocumentContext | undefined>("nodeDocument", undefined);
  const id = useNodeId();
  const state = reactive({ dirty: false, error: "" });
  if (id) context?.states?.set(id, state);
  onScopeDispose(() => { if (id && context?.states?.get(id) === state) context.states.delete(id); });
  return state;
}
