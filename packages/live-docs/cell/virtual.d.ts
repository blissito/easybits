declare module "virtual:client" {
  export const CLIENT_JS: string;
  export const CLIENT_VERSION: string;
}

declare module "*.webp" {
  const bytes: Uint8Array;
  export default bytes;
}
