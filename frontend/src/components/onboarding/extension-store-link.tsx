const EXTENSION_STORE_URL = process.env.NEXT_PUBLIC_EXTENSION_STORE_URL?.trim() ?? "";

export function ExtensionStoreLink() {
  if (!EXTENSION_STORE_URL) {
    return null;
  }
  return (
    <a
      href={EXTENSION_STORE_URL}
      className="text-sm font-medium text-primary hover:underline"
      target="_blank"
      rel="noopener noreferrer"
    >
      Get the extension
    </a>
  );
}
