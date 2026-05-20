interface ChromeRuntime {
  sendMessage(
    extensionId: string,
    message: unknown,
    responseCallback?: (response: unknown) => void
  ): void;
  lastError?: { message?: string };
}

interface ChromeNamespace {
  runtime: ChromeRuntime;
}

declare const chrome: ChromeNamespace | undefined;
