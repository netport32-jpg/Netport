/** The small mark on an ISP's own pages: their brand leads, NetPort signs underneath. Google asks for nofollow on links like this. */
export function PoweredByNetPort({ className = "" }: { className?: string }) {
  return (
    <p className={`text-center text-[11px] text-muted-foreground/80 ${className}`}>
      Powered by{" "}
      <a href="https://netport.co.ke" target="_blank" rel="nofollow noopener noreferrer" className="font-semibold hover:text-foreground">
        NetPort
      </a>
    </p>
  );
}
