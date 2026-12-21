import { adapter as claude } from "./claude.mjs";
import { adapter as codex } from "./codex.mjs";

export const adapters = Object.freeze([claude, codex]);
