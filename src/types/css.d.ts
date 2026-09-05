/**
 * The Expo template imports CSS for the web target; TypeScript has no built-in
 * knowledge of those modules. Without these declarations `tsc --noEmit` fails
 * on a clean scaffold, which would mean shipping a red typecheck step in CI.
 */

declare module '*.module.css' {
  const classes: Record<string, string>;
  export default classes;
}

declare module '*.css';
