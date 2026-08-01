/**
 * The primitive set. Import from here, never from a component's own file, so the
 * surface stays small enough to keep coherent.
 *
 * The standing rule that goes with it: a component may not name a colour. If you
 * need one that does not exist, add a token in `index.css` and a variant here.
 */
export { Button, buttonVariants, type ButtonProps } from './Button';
export { Badge, badgeVariants, type BadgeProps } from './Badge';
export { Alert } from './Alert';
export { Card, CardContent, CardDescription, CardHeader, CardTitle } from './Card';
export {
  ConfirmDialog,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from './Dialog';
export {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './DropdownMenu';
export { Field, Input, Label, Select, Textarea } from './Field';
export { EmptyState, LoadingState, Spinner } from './Feedback';
export { PageHeader } from './Page';
export { Table, TBody, TD, TH, THead, TR } from './Table';
export { Tooltip, TooltipProvider } from './Tooltip';
