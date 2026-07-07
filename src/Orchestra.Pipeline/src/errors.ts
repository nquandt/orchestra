export class PipelineError extends Error {
  readonly exitCode: number;

  constructor(message: string, exitCode = 1) {
    super(message);
    this.name = "PipelineError";
    this.exitCode = exitCode;
  }
}
