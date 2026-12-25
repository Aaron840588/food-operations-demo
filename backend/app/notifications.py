import os
import json
import logging
from sqlalchemy.orm import Session
from pywebpush import webpush, WebPushException
from . import models

logger = logging.getLogger("hh_backend.notifications")


def trigger_push_notifications(title: str, body: str, db: Session):
    if os.getenv("HH_DISABLE_EXTERNAL_NOTIFICATIONS", "").strip().lower() in {
        "1",
        "true",
        "yes",
        "on",
    }:
        return

    vapid_public = os.getenv("VAPID_PUBLIC_KEY")
    vapid_private = os.getenv("VAPID_PRIVATE_KEY")
    claim_email = os.getenv("VAPID_CLAIM_EMAIL")

    if not vapid_public or not vapid_private or not claim_email:
        logger.warning("VAPID keys or claim email not configured; skipping push alerts.")
        return

    # Replace escaped newlines if any
    vapid_private = vapid_private.replace("\\n", "\n")

    subs = db.query(models.PushSubscription).all()
    logger.info("Dispatching push alert '%s' to %d subscribers.", title, len(subs))

    for sub in subs:
        subscription_info = {
            "endpoint": sub.endpoint,
            "keys": {
                "p256dh": sub.p256dh,
                "auth": sub.auth
            }
        }
        try:
            webpush(
                subscription_info=subscription_info,
                data=json.dumps({"title": title, "body": body}),
                vapid_private_key=vapid_private,
                vapid_claims={"sub": claim_email}
            )
            logger.info("Sent push notification to subscription %s.", sub.id)
        except WebPushException as ex:
            # Self-cleaning: if expired or gone (e.g. 404/410), delete subscription
            if ex.response is not None and ex.response.status_code in [404, 410]:
                logger.info(
                    "Push subscription %s expired (status %s); removing.",
                    sub.id,
                    ex.response.status_code,
                )
                try:
                    db.delete(sub)
                    db.commit()
                except Exception as del_err:
                    db.rollback()
                    logger.warning("Failed removing expired subscription %s (%s).", sub.id, type(del_err).__name__)
            else:
                logger.warning("WebPushException sending to subscription %s (%s).", sub.id, type(ex).__name__)
        except Exception as e:
            logger.warning("Unexpected error sending push to subscription %s (%s).", sub.id, type(e).__name__)


def check_and_trigger_low_stock_alerts(raw_ingredient_ids: list, db: Session):
    for raw_id in raw_ingredient_ids:
        ing = db.query(models.RawIngredient).filter(models.RawIngredient.id == raw_id).first()
        if ing and ing.available_stock <= ing.reorder_level:
            try:
                trigger_push_notifications(
                    title="Low Stock Alert",
                    body=f"{ing.name} has fallen to {ing.available_stock}{ing.unit} (Limit: {ing.reorder_level}{ing.unit}).",
                    db=db
                )
            except Exception as e:
                logger.warning("Error triggering low stock alert for ingredient %s (%s).", raw_id, type(e).__name__)
