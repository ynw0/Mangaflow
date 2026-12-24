import { createNodeConfig } from "@toonflow/nodes-scaffold";
import { compressNode } from "./nodeCompression.ts";
import { compactAnimationData } from "./animationDataCompaction.ts";

const config = createNodeConfig({
  name: "trumanMap",
  projectKind: "scene",
  displayName: "白模预演TrumanMap",
  author: "MangaFlow",
  github: "",
}, import.meta.url);

export default { ...config, plugins: [compactAnimationData(), compressNode(), ...config.plugins ?? []] };
