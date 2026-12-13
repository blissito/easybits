// Retirado el 14-dic-2026 (fin de la reventa de tokens). Ver app/.server/llmRetired.ts.
import type { Route } from "./+types/llm-recharge";
import { llmRetiredResponse } from "~/.server/llmRetired";

export const loader = ({ request }: Route.LoaderArgs) => llmRetiredResponse(request);
export const action = ({ request }: Route.ActionArgs) => llmRetiredResponse(request);
