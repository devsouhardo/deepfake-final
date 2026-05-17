export function Footer() {
  return (
    <footer className="border-t border-border bg-background py-8 text-center">
      <div className="mx-auto max-w-4xl px-4">
        <p className="mb-2 text-lg font-semibold text-foreground">DeepCheck AI</p>
        <p className="mb-4 text-muted-foreground">Simple video verification for a safer digital world.</p>
        <div className="flex justify-center space-x-4 text-sm text-muted-foreground">
          <span>&copy; {new Date().getFullYear()} DeepCheck AI. All rights reserved.</span>
          <span>&bull;</span>
          <a href="#" className="transition-colors hover:text-primary">
            Privacy Note
          </a>
        </div>
      </div>
    </footer>
  );
}
