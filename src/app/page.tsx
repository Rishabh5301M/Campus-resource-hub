import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { getEnv } from "@/lib/env";
import {
  getDriveAccountsOverview,
  type DriveAccountSectionDTO,
} from "@/lib/accounts";
import { getOpenRequestsCount } from "@/lib/requests";
import ResourceHubClient from "@/components/ResourceHubClient";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  let initialAccounts: DriveAccountSectionDTO[] | undefined;
  let initialMaxUploadSizeMb = 25;
  let initialOpenRequestsCount = 0;

  try {
    const [overview, openCount] = await Promise.all([
      getDriveAccountsOverview(),
      getOpenRequestsCount(),
    ]);
    initialAccounts = overview.accounts;
    initialMaxUploadSizeMb = overview.maxUploadSizeMb;
    initialOpenRequestsCount = openCount;
  } catch (err) {
    console.error("[HOME SSR] Failed to load initial Drive folders:", err);
  }

  const { appName } = getEnv();

  return (
    <ResourceHubClient
      user={user}
      appName={appName}
      initialAccounts={initialAccounts}
      initialMaxUploadSizeMb={initialMaxUploadSizeMb}
      initialOpenRequestsCount={initialOpenRequestsCount}
    />
  );
}
