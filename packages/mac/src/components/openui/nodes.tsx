import { ViewBlock } from '../views/ViewBlock.js';

type Child<P> = { readonly props: P } | null | undefined;
type Cell = string | number | boolean | null;

/** A skipped optional argument arrives as null: Beluga's specs want it left out. */
export const clean = <P extends object>(props: P): P => Object.fromEntries(Object.entries(props).filter(([, v]) => v !== null && v !== undefined && v !== '')) as P;

export const childProps = <P extends object>(list: ReadonlyArray<Child<P>> | null | undefined): P[] => (list ?? []).flatMap((child) => (child?.props ? [clean(child.props)] : []));

export const asList = <T,>(value: readonly T[] | T | null | undefined): T[] => {
  if (Array.isArray(value)) return [...(value as readonly T[])];
  if (value === null || value === undefined) return [];
  return [value as T];
};

/** A cell holding a part (a Tag, some text) reads as its words. */
export const cellOf = (value: object | Cell | undefined): Cell => {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object') return value;
  const props = (value as { props?: { text?: Cell; label?: Cell } }).props;
  return String(props?.text ?? props?.label ?? '');
};

export const View = ({ spec }: { spec: object }) => <ViewBlock code={JSON.stringify(spec)} type="any" />;
