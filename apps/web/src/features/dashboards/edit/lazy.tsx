import { lazy, Suspense, type ComponentProps } from 'react';
import type { GadgetEditForm as Form } from './GadgetEditForm';

// The gadget form is only needed while editing, so it loads on demand and stays out of the entry chunk.
const Loaded = lazy(() => import('./GadgetEditForm').then((m) => ({ default: m.GadgetEditForm })));

export function GadgetEditForm(props: ComponentProps<typeof Form>) {
  return (
    <Suspense fallback={null}>
      <Loaded {...props} />
    </Suspense>
  );
}

// The dashboard dialogs open on a click, so they load then.
type Dialogs = typeof import('./dialogs');
const SaveAs = lazy(() => import('./dialogs').then((m) => ({ default: m.SaveAsDialog })));
const Rename = lazy(() => import('./dialogs').then((m) => ({ default: m.RenameDialog })));
const ConfirmDelete = lazy(() =>
  import('./dialogs').then((m) => ({ default: m.ConfirmDeleteDialog })),
);
const Conflict = lazy(() => import('./dialogs').then((m) => ({ default: m.ConflictDialog })));

export function SaveAsDialog(props: ComponentProps<Dialogs['SaveAsDialog']>) {
  return props.open ? (
    <Suspense fallback={null}>
      <SaveAs {...props} />
    </Suspense>
  ) : null;
}
export function RenameDialog(props: ComponentProps<Dialogs['RenameDialog']>) {
  return props.open ? (
    <Suspense fallback={null}>
      <Rename {...props} />
    </Suspense>
  ) : null;
}
export function ConfirmDeleteDialog(props: ComponentProps<Dialogs['ConfirmDeleteDialog']>) {
  return props.open ? (
    <Suspense fallback={null}>
      <ConfirmDelete {...props} />
    </Suspense>
  ) : null;
}
export function ConflictDialog(props: ComponentProps<Dialogs['ConflictDialog']>) {
  return props.action !== null ? (
    <Suspense fallback={null}>
      <Conflict {...props} />
    </Suspense>
  ) : null;
}
