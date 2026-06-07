-- New users skip phone onboarding and go straight to billing.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    provider TEXT;
    resolved_signup_method TEXT;
BEGIN
    provider := COALESCE(NEW.raw_app_meta_data ->> 'provider', 'email');
    resolved_signup_method := CASE
        WHEN provider = 'google' THEN 'google'
        ELSE 'email'
    END;

    INSERT INTO public.user_accounts (
        user_id,
        email,
        full_name,
        signup_method,
        onboarding_status
    )
    VALUES (
        NEW.id,
        NEW.email,
        COALESCE(
            NEW.raw_user_meta_data ->> 'full_name',
            NEW.raw_user_meta_data ->> 'name'
        ),
        resolved_signup_method,
        'card_required'
    );

    RETURN NEW;
END;
$$;
