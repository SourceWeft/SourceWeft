import { AdminPage } from "../../_components/admin-page";
import { UserDetailAdmin } from "../_components/user-detail-admin";

export default async function AdminUserPage({
  params,
}: {
  params: Promise<{ userId: string }>;
}) {
  const { userId } = await params;
  return (
    <AdminPage>
      <UserDetailAdmin userId={decodeURIComponent(userId)} />
    </AdminPage>
  );
}
