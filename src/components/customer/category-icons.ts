import {
  ArrowDown, ArrowUp, CreditCard, Gauge, Home, MessageCircle, Receipt, Router, Truck, Wifi, WifiOff, type LucideIcon,
} from "lucide-react";

/** Icons a ticket category can use. Named one by one: importing the whole set adds 130 KB to the download. */
const CATEGORY_ICONS: Record<string, LucideIcon> = {
  ArrowDown, ArrowUp, CreditCard, Gauge, Home, MessageCircle, Receipt, Router, Truck, Wifi, WifiOff,
};

export const categoryIcon = (name: string | null | undefined): LucideIcon => CATEGORY_ICONS[name ?? ""] ?? MessageCircle;
