import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { KeySquare } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { controlApi } from "@/lib/control-api";
import { errorMessage } from "@/lib/api";

/** Help a subscriber back into the portal without staff ever seeing their password (§23). */
export function PortalPasswordMenu({ customerId, name }: { customerId: string; name: string }) {
  const [confirm, setConfirm] = useState<"link" | "temporary" | null>(null);
  const send = useMutation({
    mutationFn: (mode: "link" | "temporary") => controlApi.portalPassword(customerId, mode),
    onSuccess: (r, mode) => {
      toast.success(mode === "link" ? `Reset link sent by ${r.channel === "email" ? "email" : "SMS"}` : "Temporary password sent by SMS", {
        description: mode === "temporary" ? "They'll be asked to choose their own when they sign in." : undefined,
      });
      setConfirm(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="outline">
            <KeySquare className="mr-1 h-4 w-4" /> Portal login
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Can't get into the customer portal?</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setConfirm("link")}>Send a reset link</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setConfirm("temporary")}>Send a temporary password</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === "link" ? "Send a reset link?" : "Send a temporary password?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "link"
                ? `${name} gets a link to choose a new password. Their current password keeps working until they do.`
                : `${name} gets a one-time password by SMS and must change it on first sign-in. Their other devices are signed out. You won't see the password.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={send.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (confirm) send.mutate(confirm);
              }}
            >
              Send
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
