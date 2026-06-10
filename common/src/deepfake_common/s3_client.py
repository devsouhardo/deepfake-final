from __future__ import annotations

from functools import lru_cache

import boto3
from botocore.client import BaseClient
from botocore.config import Config as BotoConfig

from .s3_config import S3Config


@lru_cache
def create_s3_client(
    endpoint_url: str,
    region_name: str,
    access_key_id: str,
    secret_access_key: str,
    addressing_style: str,
) -> BaseClient:
    addressing = addressing_style.lower()
    s3_config = BotoConfig(
        region_name=region_name,
        s3={"addressing_style": addressing if addressing in {"auto", "path", "virtual"} else "auto"},
    )
    return boto3.client(
        "s3",
        endpoint_url=endpoint_url or None,
        aws_access_key_id=access_key_id or None,
        aws_secret_access_key=secret_access_key or None,
        config=s3_config,
    )


def client_for_config(config: S3Config) -> BaseClient:
    return create_s3_client(
        config.endpoint_url,
        config.region_name,
        config.access_key_id,
        config.secret_access_key,
        config.addressing_style,
    )


def io_worker_count(item_count: int, concurrency: int) -> int:
    if item_count <= 0:
        return 0
    return min(item_count, max(1, concurrency))
