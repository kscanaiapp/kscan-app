// Entry point. The logic is in handler.ts so tests can run it as a function.
import { handleKickscrewSneakerDescription } from './handler.ts';

Deno.serve((req) => handleKickscrewSneakerDescription(req));
