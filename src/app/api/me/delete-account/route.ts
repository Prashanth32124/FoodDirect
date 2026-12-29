import { handleAccountDeletion } from "@/lib/account-deletion";

export async function POST(request: Request) {
  return handleAccountDeletion(request);
}
