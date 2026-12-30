from rest_framework.permissions import BasePermission


class IsManager(BasePermission):
    message = "Only an admin account can perform this action."

    def has_permission(self, request, view):
        return bool(request.user and request.user.is_authenticated and request.user.is_manager)
