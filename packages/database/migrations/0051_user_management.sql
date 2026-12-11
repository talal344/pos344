SET LOCAL search_path = pg_catalog, pos, pg_temp;

-- User Management and Roles & Permissions (Retail v1 T1.2). The membership
-- and role model has existed since the foundation migration; this adds the
-- administration functions. All of them require settings.manage in the
-- database and write audit-log entries. Inviting by email is not possible
-- here: the API holds only the Supabase publishable key, so a person must
-- create their POS Pro account first and is then added by email.
-- Seeded roles cannot be renamed or deleted because migrations grant new
-- permissions by role name; their permissions remain editable, except that
-- Business Owner must keep settings.manage and the business must always
-- retain at least one active member who can manage settings.

CREATE FUNCTION pos.require_settings_manage(scope_id uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF pos.has_business_permission(scope_id, 'settings.manage') IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'This action requires the settings permission' USING ERRCODE = '42501';
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION require_settings_manage(uuid) FROM PUBLIC;

CREATE FUNCTION pos.is_system_role(role_name text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pos, pg_temp AS $$
    SELECT role_name IN ('Business Owner', 'Business Admin', 'Branch Manager', 'Accountant', 'Cashier',
        'Salesperson', 'Inventory Manager', 'Purchase Manager', 'HR Manager', 'Auditor', 'Report Viewer')
$$;
REVOKE ALL ON FUNCTION is_system_role(text) FROM PUBLIC;

CREATE FUNCTION pos.require_settings_holder(scope_id uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM business_memberships membership
        JOIN role_permissions permission USING (business_id, role_id)
        WHERE membership.business_id = scope_id AND membership.status = 'active'
            AND permission.permission_key = 'settings.manage'
    ) THEN
        RAISE EXCEPTION 'The business must keep at least one active member who can manage settings'
            USING ERRCODE = 'P0616';
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION require_settings_holder(uuid) FROM PUBLIC;

CREATE FUNCTION pos.list_business_members(scope_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    PERFORM pos.require_settings_manage(scope_id);
    RETURN COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'userId', member.user_id, 'name', account.full_name, 'email', account.email,
            'roleId', member.role_id, 'roleName', role.name, 'status', member.status,
            'isSelf', member.user_id = pos.context_user_id(), 'createdAt', member.created_at)
            ORDER BY account.email)
        FROM business_memberships member
        JOIN users account ON account.id = member.user_id
        JOIN roles role ON (role.business_id, role.id) = (member.business_id, member.role_id)
        WHERE member.business_id = scope_id
    ), '[]'::jsonb);
END;
$$;

CREATE FUNCTION pos.add_business_member(scope_id uuid, member_email text, target_role uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    target_user uuid;
    role_name text;
BEGIN
    PERFORM pos.require_settings_manage(scope_id);
    SELECT id INTO target_user FROM users WHERE lower(email) = lower(btrim(COALESCE(member_email, '')));
    IF target_user IS NULL THEN
        RAISE EXCEPTION 'No POS Pro account exists for this email' USING ERRCODE = 'P0611';
    END IF;
    SELECT name INTO role_name FROM roles WHERE (business_id, id) = (scope_id, target_role);
    IF role_name IS NULL THEN
        RAISE EXCEPTION 'Role not found in this business' USING ERRCODE = 'P0612';
    END IF;
    IF EXISTS (SELECT 1 FROM business_memberships
               WHERE (business_id, user_id) = (scope_id, target_user)) THEN
        RAISE EXCEPTION 'This user is already a member of the business' USING ERRCODE = 'P0613';
    END IF;
    INSERT INTO business_memberships (business_id, user_id, role_id) VALUES (scope_id, target_user, target_role);
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, pos.context_user_id(), 'create', 'membership', target_user,
        jsonb_build_object('email', lower(btrim(member_email)), 'role', role_name));
    RETURN target_user;
END;
$$;

CREATE FUNCTION pos.update_business_member(scope_id uuid, target_user uuid,
    target_role uuid, target_status text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    existing_role_id uuid;
    existing_status text;
BEGIN
    PERFORM pos.require_settings_manage(scope_id);
    SELECT role_id, status INTO existing_role_id, existing_status FROM business_memberships
    WHERE (business_id, user_id) = (scope_id, target_user) FOR UPDATE;
    IF existing_role_id IS NULL THEN
        RAISE EXCEPTION 'Member not found in this business' USING ERRCODE = 'P0614';
    END IF;
    IF target_status IS NOT NULL AND target_status NOT IN ('active', 'suspended') THEN
        RAISE EXCEPTION 'Invalid membership status' USING ERRCODE = '22023';
    END IF;
    IF target_status = 'suspended' AND target_user = pos.context_user_id() THEN
        RAISE EXCEPTION 'You cannot suspend your own membership' USING ERRCODE = 'P0615';
    END IF;
    IF target_role IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM roles WHERE (business_id, id) = (scope_id, target_role)) THEN
        RAISE EXCEPTION 'Role not found in this business' USING ERRCODE = 'P0612';
    END IF;
    UPDATE business_memberships
    SET role_id = COALESCE(target_role, role_id), status = COALESCE(target_status, status)
    WHERE (business_id, user_id) = (scope_id, target_user);
    PERFORM pos.require_settings_holder(scope_id);
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, pos.context_user_id(), 'update', 'membership', target_user,
        jsonb_build_object('roleId', COALESCE(target_role, existing_role_id),
            'status', COALESCE(target_status, existing_status)));
END;
$$;

CREATE FUNCTION pos.list_business_roles(scope_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
BEGIN
    PERFORM pos.require_settings_manage(scope_id);
    RETURN jsonb_build_object(
        'roles', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', role.id, 'name', role.name, 'system', pos.is_system_role(role.name),
                'memberCount', (SELECT count(*) FROM business_memberships member
                                WHERE (member.business_id, member.role_id) = (role.business_id, role.id)),
                'permissions', COALESCE((
                    SELECT jsonb_agg(permission_key ORDER BY permission_key) FROM role_permissions
                    WHERE (business_id, role_id) = (role.business_id, role.id)), '[]'::jsonb))
                ORDER BY pos.is_system_role(role.name) DESC, role.name)
            FROM roles role WHERE role.business_id = scope_id
        ), '[]'::jsonb),
        'permissions', COALESCE((
            SELECT jsonb_agg(key ORDER BY key) FROM permissions
        ), '[]'::jsonb)
    );
END;
$$;

CREATE FUNCTION pos.checked_role_permissions(permission_keys text[]) RETURNS text[]
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    cleaned text[];
BEGIN
    SELECT COALESCE(array_agg(DISTINCT key ORDER BY key), '{}') INTO cleaned
    FROM unnest(COALESCE(permission_keys, '{}')) AS keys(key);
    IF EXISTS (SELECT 1 FROM unnest(cleaned) AS keys(key)
               WHERE NOT EXISTS (SELECT 1 FROM permissions WHERE permissions.key = keys.key)) THEN
        RAISE EXCEPTION 'Unknown permission' USING ERRCODE = 'P0621';
    END IF;
    RETURN cleaned;
END;
$$;
REVOKE ALL ON FUNCTION checked_role_permissions(text[]) FROM PUBLIC;

CREATE FUNCTION pos.create_business_role(scope_id uuid, role_name text, permission_keys text[]) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    new_role uuid;
    cleaned text[] := pos.checked_role_permissions(permission_keys);
BEGIN
    PERFORM pos.require_settings_manage(scope_id);
    INSERT INTO roles (business_id, name) VALUES (scope_id, btrim(role_name)) RETURNING id INTO new_role;
    INSERT INTO role_permissions (business_id, role_id, permission_key)
    SELECT scope_id, new_role, key FROM unnest(cleaned) AS keys(key);
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, pos.context_user_id(), 'create', 'role', new_role,
        jsonb_build_object('name', btrim(role_name), 'permissions', to_jsonb(cleaned)));
    RETURN new_role;
END;
$$;

CREATE FUNCTION pos.update_business_role(scope_id uuid, target_role uuid,
    role_name text, permission_keys text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    existing_name text;
    cleaned text[];
BEGIN
    PERFORM pos.require_settings_manage(scope_id);
    SELECT name INTO existing_name FROM roles
    WHERE (business_id, id) = (scope_id, target_role) FOR UPDATE;
    IF existing_name IS NULL THEN
        RAISE EXCEPTION 'Role not found in this business' USING ERRCODE = 'P0622';
    END IF;
    IF role_name IS NOT NULL AND btrim(role_name) <> existing_name AND pos.is_system_role(existing_name) THEN
        RAISE EXCEPTION 'Built-in roles cannot be renamed' USING ERRCODE = 'P0625';
    END IF;
    IF permission_keys IS NOT NULL THEN
        cleaned := pos.checked_role_permissions(permission_keys);
        IF existing_name = 'Business Owner' AND NOT ('settings.manage' = ANY(cleaned)) THEN
            RAISE EXCEPTION 'Business Owner must keep the settings permission' USING ERRCODE = 'P0623';
        END IF;
        DELETE FROM role_permissions WHERE (business_id, role_id) = (scope_id, target_role);
        INSERT INTO role_permissions (business_id, role_id, permission_key)
        SELECT scope_id, target_role, key FROM unnest(cleaned) AS keys(key);
        PERFORM pos.require_settings_holder(scope_id);
    END IF;
    IF role_name IS NOT NULL THEN
        UPDATE roles SET name = btrim(role_name) WHERE (business_id, id) = (scope_id, target_role);
    END IF;
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, pos.context_user_id(), 'update', 'role', target_role,
        jsonb_build_object('name', COALESCE(btrim(role_name), existing_name),
            'permissions', CASE WHEN cleaned IS NULL THEN NULL ELSE to_jsonb(cleaned) END));
END;
$$;

CREATE FUNCTION pos.delete_business_role(scope_id uuid, target_role uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pos, pg_temp AS $$
DECLARE
    existing_name text;
BEGIN
    PERFORM pos.require_settings_manage(scope_id);
    SELECT name INTO existing_name FROM roles
    WHERE (business_id, id) = (scope_id, target_role) FOR UPDATE;
    IF existing_name IS NULL THEN
        RAISE EXCEPTION 'Role not found in this business' USING ERRCODE = 'P0622';
    END IF;
    IF pos.is_system_role(existing_name) THEN
        RAISE EXCEPTION 'Built-in roles cannot be deleted' USING ERRCODE = 'P0625';
    END IF;
    IF EXISTS (SELECT 1 FROM business_memberships
               WHERE (business_id, role_id) = (scope_id, target_role)) THEN
        RAISE EXCEPTION 'This role still has members' USING ERRCODE = 'P0626';
    END IF;
    DELETE FROM role_permissions WHERE (business_id, role_id) = (scope_id, target_role);
    DELETE FROM roles WHERE (business_id, id) = (scope_id, target_role);
    INSERT INTO audit_logs (business_id, actor_id, action, entity_type, entity_id, details)
    VALUES (scope_id, pos.context_user_id(), 'delete', 'role', target_role,
        jsonb_build_object('name', existing_name));
END;
$$;

REVOKE ALL ON FUNCTION list_business_members(uuid), add_business_member(uuid, text, uuid),
    update_business_member(uuid, uuid, uuid, text), list_business_roles(uuid),
    create_business_role(uuid, text, text[]), update_business_role(uuid, uuid, text, text[]),
    delete_business_role(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_business_members(uuid), add_business_member(uuid, text, uuid),
    update_business_member(uuid, uuid, uuid, text), list_business_roles(uuid),
    create_business_role(uuid, text, text[]), update_business_role(uuid, uuid, text, text[]),
    delete_business_role(uuid, uuid) TO pos_runtime;
