// Type-level view of the JSON fields already validated by the two Data adapters.
export type FieldSpec =
  | { type: 'integer'; minimum?: number }
  | {
      type: 'string';
      minLength?: number;
      maxLength?: number;
      pattern?: string;
      format?: 'date';
    };
type Scalar<S extends FieldSpec> = S extends { type: 'integer' } ? number : string;
export type ToolArgs<P extends Record<string, FieldSpec>, R extends keyof P> = {
  [K in R]-?: Scalar<P[K]>;
} & {
  [K in Exclude<keyof P, R>]?: Scalar<P[K]>;
};
