declare module "*.svg" {
  // Match next/image-types/global so typecheck passes before next-env.d.ts is generated.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const content: any;
  export default content;
}
