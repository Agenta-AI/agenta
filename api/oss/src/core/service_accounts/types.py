class ServiceAccountError(Exception):
    """Base for the service accounts domain."""

    def __init__(self, message: str):
        self.message = message
        super().__init__(message)


class ServiceAccountNotFound(ServiceAccountError):
    def __init__(self, message: str = "Service account not found."):
        super().__init__(message)


class ServiceAccountKeyNotFound(ServiceAccountError):
    def __init__(self, message: str = "API key not found."):
        super().__init__(message)
