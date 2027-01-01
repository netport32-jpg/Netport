import { useQuery } from "@tanstack/react-query";
import { MESSAGES_KEY, messagesApi } from "@/lib/messages-api";

/** The message balance, its price, and how to pay for more. */
export const useSmsWallet = () => useQuery({ queryKey: [...MESSAGES_KEY, "wallet"], queryFn: messagesApi.wallet });
