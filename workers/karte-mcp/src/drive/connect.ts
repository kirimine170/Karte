import type { Env } from "../shared";
import { Budget, DriveRelogin, type DriveAccess } from "./access";
import { ServiceAccountDrive } from "./service-account";
import { UserOAuthDrive } from "./user-oauth";

export function connectDrive(env: Env, budget: Budget): DriveAccess {
  const mode = env.DRIVE_AUTH?.trim() || "service_account";
  if (env.DRIVE_KIND === "my-drive" && mode !== "user_oauth") {
    throw new DriveRelogin("My Drive requires DRIVE_AUTH=user_oauth");
  }
  if (mode === "user_oauth") return new UserOAuthDrive(env, budget);
  if (mode === "service_account") return new ServiceAccountDrive(env, budget);
  throw new DriveRelogin("DRIVE_AUTH must be service_account or user_oauth");
}
