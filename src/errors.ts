/** The handover could not be generated. Must surface as a non-2xx response, never as an empty handover. */
export class GenerationError extends Error {
  constructor(public code: "not_configured" | "model_unavailable" | "model_invalid_output", message: string) {
    super(message);
  }
}
