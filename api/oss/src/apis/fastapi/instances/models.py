from pydantic import BaseModel


class InstanceOperationsResponse(BaseModel):
    count: int
    operations: list[str]
