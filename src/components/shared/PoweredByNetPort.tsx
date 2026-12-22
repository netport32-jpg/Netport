/** The small mark on an ISP's own pages: their brand leads, NetPort signs underneath. */
export function PoweredByNetPort({ className = "" }: { className?: string }) {
  return (
    <p className={`text-center text-[11px] text-muted-foreground/80 ${className}`}>
      Powered by{" "}
      <a href="https://netport.vercel.app" target="_blank" rel="noopener noreferrer" className="font-semibold hover:text-foreground">
        NetPort
      </a>
    </p>
  );
}
