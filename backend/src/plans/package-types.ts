import type { PackageChannel, PackageVisibility, VisibilityRules } from '../database/schema';

export type { PackageChannel };

/** The plan columns visibility needs (keeps the evaluator testable without a DB row). */
export interface PlanRowLike {
  id: string;
  isActive: boolean;
  deletedAt: Date | null;
  visibleOn: PackageChannel[];
  siteIds: string[] | null;
  visibility: PackageVisibility;
  visibilityRules: VisibilityRules | null;
}
