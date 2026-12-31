declare module "react" {
  export type DependencyList = readonly unknown[];
  export type EffectCallback = () => void | (() => void);
  export type SetStateAction<S> = S | ((prevState: S) => S);
  export type Dispatch<A> = (value: A) => void;
  export function useEffect(effect: EffectCallback, deps?: DependencyList): void;
  export function useState<S>(initialState: S | (() => S)): [S, Dispatch<SetStateAction<S>>];
  export type ReactNode = unknown;
  export type ComponentType<P = Record<string, unknown>> = (props: P) => ReactNode;
}

declare module "react/jsx-runtime" {
  export namespace JSX {
    export interface IntrinsicAttributes {
      key?: string | number | null;
    }
  }
  export function jsx(type: unknown, props: Record<string, unknown>, key?: unknown): unknown;
  export function jsxs(type: unknown, props: Record<string, unknown>, key?: unknown): unknown;
  export const Fragment: unknown;
}
