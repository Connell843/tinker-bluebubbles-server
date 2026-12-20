import React from 'react';
import {
    FormControl,
    FormHelperText,
    Checkbox,
    Text
} from '@chakra-ui/react';
import { useAppSelector } from '../../hooks';
import { onCheckboxToggle } from '../../actions/ConfigActions';

export interface TrackAbandonedTypingFieldProps {
    helpText?: string;
}

export const TrackAbandonedTypingField = ({ helpText }: TrackAbandonedTypingFieldProps): JSX.Element => {
    const track: boolean = (useAppSelector(state => state.config.track_abandoned_typing) ?? true);
    const minutes = Number(useAppSelector(state => state.config.abandoned_typing_minutes) ?? 5);

    return (
        <FormControl>
            <Checkbox id='track_abandoned_typing' isChecked={track} onChange={onCheckboxToggle}>
                Track Typing Without Sending
            </Checkbox>
            <FormHelperText>
                {helpText ?? (
                    <Text>
                        When enabled, the server notes when someone starts typing in a chat and then sends nothing
                        within {minutes} minutes, and tells your devices. Records are kept for 30 days. Turning this
                        off deletes them. Needs the Private API; group chats don't report typing, so only
                        one-to-one chats are tracked.
                    </Text>
                )}
            </FormHelperText>
        </FormControl>
    );
};
