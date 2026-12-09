import logging
import os

import uvicorn

from .db import initialize

if __name__ == "__main__":
    if os.getenv("BOOKING_LLM_LOG_BODY") == "1":
        model_log = logging.getLogger("booking.chat_model")
        model_log.addHandler(logging.StreamHandler())
        model_log.setLevel(logging.INFO)
        model_log.propagate = False
    initialize()
    uvicorn.run("app.main:app", host="127.0.0.1", port=8000, proxy_headers=False)
