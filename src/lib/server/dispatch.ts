import { getSecret } from "astro:env/server";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";

const candidatesSchema = z.array(z.object({
  pro_id: z.guid(),
  distance_miles: z.number().nonnegative(),
}));

function dispatchClient() {
  const url = import.meta.env.PUBLIC_SUPABASE_URL;
  const key = getSecret("SUPABASE_SECRET_KEY")?.trim();
  if (!url || !key) throw new Error("Dispatch requires PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY.");
  return createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
}

/** Call only on the server. Returns eligible IDs and distances in dispatch order. */
export async function findEligiblePros(jobLat: number, jobLng: number, requiredCategories: readonly string[]) {
  const { data, error } = await dispatchClient().rpc("find_eligible_pros", {
    job_lat: jobLat,
    job_lng: jobLng,
    required_categories: [...requiredCategories],
  });
  if (error) throw new Error("Unable to find eligible pros.", { cause: error });
  return candidatesSchema.parse(data).map(({ pro_id, distance_miles }) => ({
    proId: pro_id,
    distanceMiles: distance_miles,
  }));
}

/** Caller must verify that the requester owns the offer before supplying a pro ID. */
export async function acceptJobOffer(jobId: string, proId: string): Promise<boolean> {
  const { data, error } = await dispatchClient().rpc("accept_job_offer", { job_id: jobId, pro_id: proId });
  if (error) throw new Error("Unable to accept job offer.", { cause: error });
  return z.boolean().parse(data);
}
