
import os


def setting(name, default=None):
    """Keep existing deployments' database, demo mode and partner keys working."""
    return os.getenv(f"DINELY_{name}", os.getenv(f"DIRECTDINE_{name}", default))
