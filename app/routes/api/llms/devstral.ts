// Retirado el 14-dic-2026: era un pase sin auth a un Ollama interno. Ver app/.server/llmRetired.ts.
import type { Route } from "./+types/devstral";
import { llmRetiredResponse } from "~/.server/llmRetired";

export const loader = ({ request }: Route.LoaderArgs) => llmRetiredResponse(request);
export const action = ({ request }: Route.ActionArgs) => llmRetiredResponse(request);
