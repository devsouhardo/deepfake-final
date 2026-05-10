export function Footer() {
  return (
    <footer className="py-8 text-center border-t border-slate-800 bg-slate-950/50">
      <div className="max-w-4xl mx-auto px-4">
        <p className="text-white font-semibold text-lg mb-2">DeepCheck AI</p>
        <p className="text-slate-500 mb-4">Simple video verification for a safer digital world.</p>
        <div className="text-sm text-slate-600 flex justify-center space-x-4">
          <span>&copy; {new Date().getFullYear()} DeepCheck AI. All rights reserved.</span>
          <span>&bull;</span>
          <a href="#" className="hover:text-[#07c7aa] transition-colors">Privacy Note</a>
        </div>
      </div>
    </footer>
  );
}
