import {notFound} from "next/navigation";
import WebsiteSubscription from "./WebsiteSubscription";

export const dynamic="force-dynamic";
export const revalidate=0;
export default function SubscriptionPage(){
  if(process.env.POTAPOFF_WEB_SUBSCRIPTION_ENABLED!=="1") notFound();
  return <WebsiteSubscription/>;
}
