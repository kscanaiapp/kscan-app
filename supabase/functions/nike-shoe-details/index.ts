// Entry point. The logic is in handler.ts so tests can run it as a function.
import { handleNikeShoeDetails } from './handler.ts';

Deno.serve((req) => handleNikeShoeDetails(req));
